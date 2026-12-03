import { describe, expect, it } from "vite-plus/test";
import {
  ORCHESTRATION_SQUADS,
  formatOrchestrationSquadInstructions,
  getOrchestrationSquad,
  isOrchestrationSquadId,
} from "./orchestrationSquads.ts";

describe("orchestrationSquads", () => {
  it("defines 8 unique classical-named squads with short names (<=4 chars)", () => {
    expect(ORCHESTRATION_SQUADS).toHaveLength(8);
    const ids = new Set(ORCHESTRATION_SQUADS.map((squad) => squad.id));
    expect(ids.size).toBe(8);
    for (const squad of ORCHESTRATION_SQUADS) {
      expect(squad.name.length).toBeGreaterThan(0);
      expect(squad.name.length).toBeLessThanOrEqual(4);
      expect(squad.flow.length).toBeGreaterThan(0);
    }
  });

  it("validates squad ids and defaults unknown values to off", () => {
    expect(isOrchestrationSquadId("liangyi")).toBe(true);
    expect(isOrchestrationSquadId("chunqiu")).toBe(true);
    expect(isOrchestrationSquadId("unknown")).toBe(false);
    expect(isOrchestrationSquadId(null)).toBe(false);
    expect(getOrchestrationSquad(null).id).toBe("off");
    expect(getOrchestrationSquad(undefined).id).toBe("off");
  });

  it("returns null instructions for off and structured instructions with Neon doc rule for active squads", () => {
    expect(formatOrchestrationSquadInstructions("off")).toBeNull();
    expect(formatOrchestrationSquadInstructions(null)).toBeNull();
    expect(formatOrchestrationSquadInstructions(undefined)).toBeNull();

    for (const squad of ORCHESTRATION_SQUADS) {
      if (squad.id === "off") continue;
      const text = formatOrchestrationSquadInstructions(squad.id);
      expect(text).not.toBeNull();
      expect(text).toContain(`<t3_orchestration_squad id="${squad.id}">`);
      expect(text).toContain("antigravity/gemini-4-neon");
      expect(text).toContain("Never invoke pay-per-token claudeAgent");
      expect(text).toContain("</t3_orchestration_squad>");
    }
  });
});
