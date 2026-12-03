import type { OrchestrationSquadId } from "@t3tools/contracts";

export interface OrchestrationSquadStep {
  readonly step: string;
  readonly parallel?: boolean;
  /** `null` means whichever single model is currently selected in the composer. */
  readonly model: string | null;
}

export interface OrchestrationSquadLeadModel {
  readonly instanceId: string;
  readonly model: string;
  readonly thoughtLevel: string;
}

export interface OrchestrationSquadDefinition {
  readonly id: OrchestrationSquadId;
  readonly name: string;
  readonly leadModel: OrchestrationSquadLeadModel | null;
  readonly flow: ReadonlyArray<OrchestrationSquadStep>;
}

export const ORCHESTRATION_SQUADS: ReadonlyArray<OrchestrationSquadDefinition> = [
  {
    id: "off",
    name: "单模型",
    leadModel: null,
    flow: [{ step: "01", model: null }],
  },
  {
    id: "sancai",
    name: "标准协作",
    leadModel: { instanceId: "antigravity", model: "gemini-4-neon", thoughtLevel: "high" },
    flow: [
      { step: "01", model: "Neon (High)" },
      { step: "02", model: "Sol (XHigh · Ultrafast)" },
      { step: "03", model: "Neon" },
    ],
  },
  {
    id: "plan_exec",
    name: "方案快执",
    leadModel: { instanceId: "antigravity", model: "gemini-4-neon", thoughtLevel: "high" },
    flow: [
      { step: "01", model: "Neon (High)" },
      { step: "02", model: "Sol (XHigh · Ultrafast)" },
      { step: "03", model: "Neon (High)" },
    ],
  },
  {
    id: "xuanjia",
    name: "严格终审",
    leadModel: { instanceId: "antigravity", model: "gemini-4-neon", thoughtLevel: "high" },
    flow: [
      { step: "01", model: "Neon (High)" },
      { step: "02", model: "Sol (XHigh · Ultrafast)" },
      { step: "∥", parallel: true, model: "Astra (High · Fast) + Opus 5.5" },
    ],
  },
  {
    id: "arch_design",
    name: "架构攻坚",
    leadModel: { instanceId: "antigravity", model: "gemini-4-neon", thoughtLevel: "high" },
    flow: [
      { step: "01", model: "Opus 5.5 (High)" },
      { step: "02", model: "Sol (XHigh · Ultrafast)" },
      { step: "03", model: "Astra (High · Fast)" },
    ],
  },
  {
    id: "liangyi",
    name: "双路排障",
    leadModel: { instanceId: "antigravity", model: "gemini-4-neon", thoughtLevel: "high" },
    flow: [
      { step: "∥", parallel: true, model: "Carbon + Astra (High · Fast)" },
      { step: "02", model: "Neon (High)" },
      { step: "03", model: "Sol (XHigh · Ultrafast)" },
    ],
  },
  {
    id: "xingchi",
    name: "批量并行",
    leadModel: { instanceId: "antigravity", model: "gemini-4-neon", thoughtLevel: "high" },
    flow: [
      { step: "01", model: "Neon (High)" },
      { step: "∥", parallel: true, model: "N × Hydrogen" },
      { step: "03", model: "Sol (XHigh · Ultrafast)" },
    ],
  },
  {
    id: "tiangong",
    name: "UI 精修",
    leadModel: { instanceId: "antigravity", model: "gemini-4-neon", thoughtLevel: "high" },
    flow: [
      { step: "01", model: "Neon (High)" },
      { step: "02", model: "Opus 5.5 / Sonnet (High)" },
      { step: "03", model: "Neon (High)" },
    ],
  },
  {
    id: "zhaodan",
    name: "全库审计",
    leadModel: { instanceId: "antigravity", model: "gemini-4-carbon", thoughtLevel: "high" },
    flow: [
      { step: "01", model: "Carbon (High)" },
      { step: "02", model: "Astra (High · Fast)" },
      { step: "03", model: "Neon (High)" },
    ],
  },
  {
    id: "chunqiu",
    name: "文档写作",
    leadModel: { instanceId: "antigravity", model: "gemini-4-neon", thoughtLevel: "high" },
    flow: [
      { step: "01", model: "Carbon / Sol (XHigh · Ultrafast)" },
      { step: "02", model: "Neon (High)" },
      { step: "03", model: "Neon (High)" },
    ],
  },
];

const SQUAD_BY_ID: ReadonlyMap<OrchestrationSquadId, OrchestrationSquadDefinition> = new Map(
  ORCHESTRATION_SQUADS.map((squad) => [squad.id, squad]),
);

export function isOrchestrationSquadId(value: unknown): value is OrchestrationSquadId {
  return typeof value === "string" && SQUAD_BY_ID.has(value as OrchestrationSquadId);
}

export function getOrchestrationSquad(
  squadId: OrchestrationSquadId | null | undefined,
): OrchestrationSquadDefinition {
  return (squadId ? SQUAD_BY_ID.get(squadId) : undefined) ?? ORCHESTRATION_SQUADS[0]!;
}

const SHARED_SQUAD_GUARDRAILS = [
  "Call orchestrator_capabilities once per thread before your first delegate_task; every review or re-audit must be a new delegate_task (never t3_thread_send).",
  'Codex speed & effort defaults (hard rules): always call codex/gpt-6.2-sol with reasoningEffort:"xhigh" and serviceTier:"ultrafast"; always cap codex/gpt-6.2-astra at reasoningEffort:"high" and serviceTier:"priority" (NEVER pass serviceTier:"ultrafast" or xhigh to gpt-6.2-astra). For antigravity models, pass the reasoning option id reported by orchestrator_capabilities (thought_level or thinking_level) set to "high" and never pass low effort.',
  'Claude budget guardrails ($200/day company API key, use with restraint): prefer antigravity/claude-opus-5-5 when available for UI polish; when using claudeAgent (claude-opus-5-5 or claude-sonnet-5-5), cap effort at "high" (NEVER use max, ultrathink, fastMode:true, or claude-fable-5-2), and limit claudeAgent to at most 1 high-leverage round per task.',
  'Name every delegate_task title with the target model name and concrete task (e.g. "GPT-6.2-Astra (high): ...", "GPT-6.2-Sol (xhigh): ...", or "Claude Opus 5.5 (high): ..."); never prefix or include the orchestration mode name in delegate_task titles.',
  "All documentation writing, summaries, specs, and Feishu docs must be authored by antigravity/gemini-4-neon.",
  "Keep the native task checklist (update_steps) in sync across orchestration runs: create the overall plan upfront, advance each stage as delegates start or return, and mark all steps done on completion.",
  "Keep heavy builds/tests serialized and never add AI attribution to commits, PRs, or docs.",
].join("\n- ");

const SQUAD_PROMPT_BODY: Readonly<Record<Exclude<OrchestrationSquadId, "off">, string>> = {
  sancai: `Active orchestration mode: 标准协作 (Daily standard loop, max 2 review rounds, 0 Claude).
1. Lead (antigravity/gemini-4-neon, high): clarify scope, inspect code, and implement UI or routine changes directly (or delegate heavy backend/Android implementation to codex/gpt-6.2-sol with reasoningEffort:"xhigh", serviceTier:"ultrafast").
2. Independent review: delegate_task(role:"review") to codex/gpt-6.2-sol (reasoningEffort:"xhigh", serviceTier:"ultrafast") to inspect the actual git diff, call sites, edge cases, and test evidence (if Sol implemented, review with Neon or escalate to codex/gpt-6.2-astra with reasoningEffort:"high", serviceTier:"priority" so author and reviewer differ).
3. Fix Blocking/Medium findings and run a fresh delegate_task recheck if needed, capping at 2 review rounds before summarizing.`,

  plan_exec: `Active orchestration mode: 方案快执 (Plan -> Fast Execute -> Verify, max 2 rounds, 0 Claude).
1. Plan & spec (antigravity/gemini-4-neon, high): inspect relevant files, clarify exact scope, and produce a concrete, unambiguous step-by-step execution plan (target files, invariants, edge cases, and targeted verification commands) before delegating.
2. Fast execution: delegate_task(role:"implementation") to codex/gpt-6.2-sol (reasoningEffort:"xhigh", serviceTier:"ultrafast") with the complete execution plan so Sol executes swiftly along the plan without re-exploring, runs targeted verification, and returns exact diff and test evidence.
3. Acceptance (antigravity/gemini-4-neon, high): inspect the actual git diff and test outputs against the plan; fix minor gaps directly or run at most one follow-up Sol delegate if Blocking/Medium gaps remain, then deliver final summary.`,

  xuanjia: `Active orchestration mode: 严格终审 (High-risk release & heterogeneous final audit loop, max 3 audit rounds).
1. Lead (antigravity/gemini-4-neon, high): map scope, invariants, and minimal verification plan.
2. Implement: delegate_task(role:"implementation") to codex/gpt-6.2-sol (reasoningEffort:"xhigh", serviceTier:"ultrafast") for minimal edits and targeted verification (keep UI aesthetics on Neon).
3. Final audit: launch codex/gpt-6.2-astra (reasoningEffort:"high", serviceTier:"priority", NEVER ultrafast) AND at most 1 round of Claude Opus 5.5 (claudeAgent/claude-opus-5-5 with effort:"high", NEVER max/ultrathink/fastMode) in parallel for heterogeneous review of the real git diff, call chains, and test outputs, classifying findings into Blocking / Medium / Low.
4. Loop fixes via Sol (xhigh, ultrafast) and fresh Astra (high, priority) rechecks until Blocking == 0 and Medium == 0 (NEVER re-invoke Claude on follow-up recheck rounds; max 3 rounds total; escalate unresolved architectural disputes to the user).`,

  arch_design: `Active orchestration mode: 架构攻坚 (Claude-led architecture & contract design, max 2 review rounds).
1. Architecture & contracts (at most 1 Claude round): delegate_task(role:"design") to claudeAgent/claude-opus-5-5 (effort:"high", NEVER max/ultrathink/fastMode) to design module boundaries, interfaces, state invariants, and risk trade-offs; Lead (antigravity/gemini-4-neon, high) aligns the plan with the user when needed.
2. Fast implementation: delegate_task(role:"implementation") to codex/gpt-6.2-sol (reasoningEffort:"xhigh", serviceTier:"ultrafast") to implement cleanly along the agreed contracts and run targeted verification tests.
3. Verification audit: delegate_task(role:"review") to codex/gpt-6.2-astra (reasoningEffort:"high", serviceTier:"priority", NEVER ultrafast) to verify edge cases and regressions; Lead (Neon) authors any architecture docs and final summary.`,

  liangyi: `Active orchestration mode: 双路排障 (Parallel blind root-cause diagnosis, 0 Claude).
1. Launch two independent read-only diagnostic delegate_task calls in parallel without sharing hypotheses: one to antigravity/gemini-4-carbon (high reasoning via capabilities option id) and one to codex/gpt-6.2-astra (reasoningEffort:"high", serviceTier:"priority", NEVER ultrafast).
2. Lead (antigravity/gemini-4-neon, high): cross-examine both reports against source evidence, eliminate false hypotheses, and decide the verified root cause.
3. Delegate minimal fix + targeted regression test to codex/gpt-6.2-sol (reasoningEffort:"xhigh", serviceTier:"ultrafast") and summarize verified findings.`,

  xingchi: `Active orchestration mode: 批量并行 (Parallel swarm batch execution, max 2 rounds, 0 Claude).
1. Lead (antigravity/gemini-4-neon, high): partition the request into N independent, non-overlapping file slices.
2. Fan out implementation in parallel across antigravity/gemini-4-hydrogen (high reasoning via capabilities option id) delegates (never run concurrent heavy builds/tests).
3. After all slices land, run one unified delegate_task(role:"review") on codex/gpt-6.2-sol (reasoningEffort:"xhigh", serviceTier:"ultrafast") over the combined git diff and verify.`,

  tiangong: `Active orchestration mode: UI 精修 (Frontend UI craft, 0 GPT usage).
1. Lead (antigravity/gemini-4-neon, high): design layout, spacing, theme tokens, and implement the UI changes.
2. Polish (at most 1 Claude round): delegate_task(role:"review") to antigravity/claude-opus-5-5 (using its capabilities reasoning option id set to "high") first; only fall back to claudeAgent/claude-sonnet-5-5 (effort:"high", NEVER max/ultrathink/GPT) if antigravity/claude-opus-5-5 is unavailable, to refine component boundaries, state hygiene, and accessibility.
3. Lead (Neon): apply refinements and verify light/dark and desktop/narrow layouts.`,

  zhaodan: `Active orchestration mode: 全库审计 (Read-only full-repository audit: do NOT edit repository files, 0 Claude).
1. Full scan: use antigravity/gemini-4-carbon (high reasoning via capabilities option id) to scan the repository holistically for architecture, memory, security, or policy risks.
2. Verification: delegate_task(role:"review") to codex/gpt-6.2-astra (reasoningEffort:"high", serviceTier:"priority", NEVER ultrafast) to verify call sites and eliminate false positives.
3. Report: have antigravity/gemini-4-neon (high reasoning via capabilities option id) author the concise, evidence-backed report with exact file paths and priorities.`,

  chunqiu: `Active orchestration mode: 文档写作 (Documentation & technical spec specialist, 0 Claude).
1. Fact verification: verify ground-truth code, interfaces, metrics, or configs (optionally delegating deep code verification to codex/gpt-6.2-sol with reasoningEffort:"xhigh", serviceTier:"ultrafast", or antigravity/gemini-4-carbon).
2. Authoring: antigravity/gemini-4-neon (high reasoning via capabilities option id) must write, structure, polish, and verify the final document (including Feishu docs when requested).`,
};

export function formatOrchestrationSquadInstructions(
  squadId: OrchestrationSquadId | null | undefined,
): string | null {
  if (!squadId || squadId === "off") return null;
  const body = SQUAD_PROMPT_BODY[squadId];
  if (!body) return null;
  return `<t3_orchestration_squad id="${squadId}">\n${body}\n\nGuardrails:\n- ${SHARED_SQUAD_GUARDRAILS}\n</t3_orchestration_squad>`;
}
