import { describe, expect, it } from "vite-plus/test";
import {
  ORCHESTRATION_SQUADS,
  formatOrchestrationSquadInstructions,
  getOrchestrationSquad,
  isOrchestrationSquadId,
} from "./orchestrationSquads.ts";

describe("orchestrationSquads", () => {
  it("defines 10 unique squads with concise names", () => {
    expect(ORCHESTRATION_SQUADS).toHaveLength(10);
    const ids = new Set(ORCHESTRATION_SQUADS.map((squad) => squad.id));
    expect(ids.size).toBe(10);
    for (const squad of ORCHESTRATION_SQUADS) {
      expect(squad.name.length).toBeGreaterThan(0);
      expect(squad.name.length).toBeLessThanOrEqual(5);
      expect(squad.flow.length).toBeGreaterThan(0);
    }
  });

  it("validates squad ids and defaults unknown values to off", () => {
    expect(isOrchestrationSquadId("plan_exec")).toBe(true);
    expect(isOrchestrationSquadId("arch_design")).toBe(true);
    expect(isOrchestrationSquadId("liangyi")).toBe(true);
    expect(isOrchestrationSquadId("chunqiu")).toBe(true);
    expect(isOrchestrationSquadId("unknown")).toBe(false);
    expect(isOrchestrationSquadId(null)).toBe(false);
    expect(getOrchestrationSquad(null).id).toBe("off");
    expect(getOrchestrationSquad(undefined).id).toBe("off");
  });

  it("returns null instructions for off and structured instructions with Sol/Astra/Claude guardrails", () => {
    expect(formatOrchestrationSquadInstructions("off")).toBeNull();
    expect(formatOrchestrationSquadInstructions(null)).toBeNull();
    expect(formatOrchestrationSquadInstructions(undefined)).toBeNull();

    for (const squad of ORCHESTRATION_SQUADS) {
      if (squad.id === "off") continue;
      const text = formatOrchestrationSquadInstructions(squad.id);
      expect(text).not.toBeNull();
      expect(text).toContain(`<t3_orchestration_squad id="${squad.id}">`);
      expect(text).toContain("antigravity/gemini-4-neon");
      expect(text).toContain(
        'always call codex/gpt-6.2-sol with reasoningEffort:"xhigh" and serviceTier:"ultrafast"',
      );
      expect(text).toContain(
        'always cap codex/gpt-6.2-astra at reasoningEffort:"high" and serviceTier:"priority" (NEVER pass serviceTier:"ultrafast" or xhigh to gpt-6.2-astra)',
      );
      expect(text).toContain("thought_level or thinking_level");
      expect(text).toContain("at most 1 high-leverage round per task");
      expect(text).toContain("update_steps");
      expect(text).toContain("never prefix or include the orchestration mode name");
      expect(text).toContain("claude-fable-5-2");
      expect(text).toContain("</t3_orchestration_squad>");
    }

    const xuanjia = formatOrchestrationSquadInstructions("xuanjia");
    expect(xuanjia).toContain("NEVER re-invoke Claude on follow-up recheck rounds");
    expect(xuanjia).not.toContain("unless there is a Blocking architectural dispute");
  });
});
