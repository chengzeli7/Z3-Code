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
      { step: "02", model: "Sol (High)" },
      { step: "03", model: "Neon" },
    ],
  },
  {
    id: "plan_exec",
    name: "方案快执",
    leadModel: { instanceId: "antigravity", model: "gemini-4-neon", thoughtLevel: "high" },
    flow: [
      { step: "01", model: "Neon (High)" },
      { step: "02", model: "Sol (High)" },
      { step: "03", model: "Neon (High)" },
    ],
  },
  {
    id: "xuanjia",
    name: "严格终审",
    leadModel: { instanceId: "antigravity", model: "gemini-4-neon", thoughtLevel: "high" },
    flow: [
      { step: "01", model: "Neon (High)" },
      { step: "02", model: "Sol (High)" },
      { step: "03", model: "Astra (XHigh)" },
    ],
  },
  {
    id: "liangyi",
    name: "双路排障",
    leadModel: { instanceId: "antigravity", model: "gemini-4-neon", thoughtLevel: "high" },
    flow: [
      { step: "∥", parallel: true, model: "Carbon + Astra" },
      { step: "02", model: "Neon (High)" },
      { step: "03", model: "Sol (High)" },
    ],
  },
  {
    id: "xingchi",
    name: "批量并行",
    leadModel: { instanceId: "antigravity", model: "gemini-4-neon", thoughtLevel: "high" },
    flow: [
      { step: "01", model: "Neon (High)" },
      { step: "∥", parallel: true, model: "N × Hydrogen" },
      { step: "03", model: "Sol (High)" },
    ],
  },
  {
    id: "tiangong",
    name: "UI 精修",
    leadModel: { instanceId: "antigravity", model: "gemini-4-neon", thoughtLevel: "high" },
    flow: [
      { step: "01", model: "Neon (High)" },
      { step: "02", model: "Opus 5.5 (Agy)" },
      { step: "03", model: "Neon (High)" },
    ],
  },
  {
    id: "zhaodan",
    name: "全库审计",
    leadModel: { instanceId: "antigravity", model: "gemini-4-carbon", thoughtLevel: "high" },
    flow: [
      { step: "01", model: "Carbon (High)" },
      { step: "02", model: "Astra (XHigh)" },
      { step: "03", model: "Neon (High)" },
    ],
  },
  {
    id: "chunqiu",
    name: "文档写作",
    leadModel: { instanceId: "antigravity", model: "gemini-4-neon", thoughtLevel: "high" },
    flow: [
      { step: "01", model: "Carbon / Sol" },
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
  'Never pass low reasoning effort: use reasoningEffort:"high" for gpt-6.2-sol, reasoningEffort:"xhigh" for gpt-6.2-astra, and thought_level:"high" for antigravity models.',
  'Name every delegate_task title with the target model name and concrete task (e.g. "GPT-6.2-Astra (xhigh): ..." or "GPT-6.2-Sol (high): ..."); never prefix or include the orchestration mode name in delegate_task titles.',
  "All documentation writing, summaries, specs, and Feishu docs must be authored by antigravity/gemini-4-neon.",
  "Keep the native task checklist (update_steps) in sync across orchestration runs: create the overall plan upfront, advance each stage as delegates start or return, and mark all steps done on completion.",
  "Never invoke pay-per-token claudeAgent or claude-fable-5-2 automatically; keep heavy builds/tests serialized and never add AI attribution to commits, PRs, or docs.",
].join("\n- ");

const SQUAD_PROMPT_BODY: Readonly<Record<Exclude<OrchestrationSquadId, "off">, string>> = {
  sancai: `Active orchestration mode: 标准协作 (Daily standard loop, max 2 review rounds).
1. Lead (antigravity/gemini-4-neon, high): clarify scope, inspect code, and implement UI or routine changes directly (or delegate heavy backend/Android implementation to codex/gpt-6.2-sol with reasoningEffort:"high").
2. Independent review: delegate_task(role:"review") to codex/gpt-6.2-sol (reasoningEffort:"high") to inspect the actual git diff, call sites, edge cases, and test evidence (if Sol implemented, review with Neon or escalate to Astra so author and reviewer differ).
3. Fix Blocking/Medium findings and run a fresh delegate_task recheck if needed, capping at 2 review rounds before summarizing.`,

  plan_exec: `Active orchestration mode: 方案快执 (Plan -> Fast Execute -> Verify, max 2 rounds).
1. Plan & spec (antigravity/gemini-4-neon, high): inspect relevant files, clarify exact scope, and produce a concrete, unambiguous step-by-step execution plan (target files, invariants, edge cases, and targeted verification commands) before delegating.
2. Fast execution: delegate_task(role:"implementation") to codex/gpt-6.2-sol (reasoningEffort:"high") with the complete execution plan so Sol executes swiftly along the plan without re-exploring, runs targeted verification, and returns exact diff and test evidence.
3. Acceptance (antigravity/gemini-4-neon, high): inspect the actual git diff and test outputs against the plan; fix minor gaps directly or run at most one follow-up Sol delegate if Blocking/Medium gaps remain, then deliver final summary.`,

  xuanjia: `Active orchestration mode: 严格终审 (High-risk release & final audit loop, max 3 audit rounds).
1. Lead (antigravity/gemini-4-neon, high): map scope, invariants, and minimal verification plan.
2. Implement: delegate_task(role:"implementation") to codex/gpt-6.2-sol (reasoningEffort:"high") for minimal edits and targeted verification (keep UI aesthetics on Neon).
3. Final audit: delegate_task(role:"review") to codex/gpt-6.2-astra (reasoningEffort:"xhigh") to inspect real git diff, call chains, and test outputs, classifying findings into Blocking / Medium / Low.
4. Loop fixes via Sol and fresh Astra rechecks until Blocking == 0 and Medium == 0 (max 3 rounds; if unresolved, report exact disagreements to the user).`,

  liangyi: `Active orchestration mode: 双路排障 (Parallel blind root-cause diagnosis).
1. Launch two independent read-only diagnostic delegate_task calls in parallel without sharing hypotheses: one to antigravity/gemini-4-carbon (thought_level:"high") and one to codex/gpt-6.2-astra (reasoningEffort:"xhigh").
2. Lead (antigravity/gemini-4-neon, high): cross-examine both reports against source evidence, eliminate false hypotheses, and decide the verified root cause.
3. Delegate minimal fix + targeted regression test to codex/gpt-6.2-sol (reasoningEffort:"high") and summarize verified findings.`,

  xingchi: `Active orchestration mode: 批量并行 (Parallel swarm batch execution, max 2 rounds).
1. Lead (antigravity/gemini-4-neon, high): partition the request into N independent, non-overlapping file slices.
2. Fan out implementation in parallel across antigravity/gemini-4-hydrogen (thought_level:"high") delegates (never run concurrent heavy builds/tests).
3. After all slices land, run one unified delegate_task(role:"review") on codex/gpt-6.2-sol (reasoningEffort:"high") over the combined git diff and verify.`,

  tiangong: `Active orchestration mode: UI 精修 (Frontend UI craft, zero GPT usage).
1. Lead (antigravity/gemini-4-neon, high): design layout, spacing, theme tokens, and implement the UI changes.
2. Polish: delegate_task(role:"review") to antigravity/claude-opus-5-5 (thought_level:"high") to refine component boundaries, state hygiene, and accessibility (use Antigravity provider only; never call claudeAgent or GPT).
3. Lead (Neon): apply refinements and verify light/dark and desktop/narrow layouts.`,

  zhaodan: `Active orchestration mode: 全库审计 (Read-only full-repository audit: do NOT edit repository files).
1. Full scan: use antigravity/gemini-4-carbon (thought_level:"high") to scan the repository holistically for architecture, memory, security, or policy risks.
2. Verification: delegate_task(role:"review") to codex/gpt-6.2-astra (reasoningEffort:"xhigh") to verify call sites and eliminate false positives.
3. Report: have antigravity/gemini-4-neon (thought_level:"high") author the concise, evidence-backed report with exact file paths and priorities.`,

  chunqiu: `Active orchestration mode: 文档写作 (Documentation & technical spec specialist).
1. Fact verification: verify ground-truth code, interfaces, metrics, or configs (optionally delegating deep code verification to codex/gpt-6.2-sol or antigravity/gemini-4-carbon).
2. Authoring: antigravity/gemini-4-neon (thought_level:"high") must write, structure, polish, and verify the final document (including Feishu docs when requested).`,
};

export function formatOrchestrationSquadInstructions(
  squadId: OrchestrationSquadId | null | undefined,
): string | null {
  if (!squadId || squadId === "off") return null;
  const body = SQUAD_PROMPT_BODY[squadId];
  if (!body) return null;
  return `<t3_orchestration_squad id="${squadId}">\n${body}\n\nGuardrails:\n- ${SHARED_SQUAD_GUARDRAILS}\n</t3_orchestration_squad>`;
}
