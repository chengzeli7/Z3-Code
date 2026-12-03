import type { OrchestrationSquadId } from "@t3tools/contracts";
import { ORCHESTRATION_SQUADS } from "@t3tools/shared/orchestrationSquads";
import { describe, expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { ComposerSquadPicker } from "./ComposerSquadPicker";

describe("ComposerSquadPicker", () => {
  it("renders a single-icon trigger with no visible text and switches modes cleanly", async () => {
    const onSquadChange = vi.fn();
    let activeSquad: OrchestrationSquadId = "off";

    const renderPicker = (squadId: OrchestrationSquadId) => (
      <TooltipProvider>
        <ComposerSquadPicker
          squadId={squadId}
          shortcutLabel="⇧⌘U"
          onSquadChange={(next) => {
            activeSquad = next;
            onSquadChange(next);
          }}
        />
      </TooltipProvider>
    );

    await using screen = await render(renderPicker(activeSquad));

    const trigger = screen.container.querySelector<HTMLButtonElement>(
      'button[data-composer-shortcut="composer.squad"]',
    );
    expect(trigger).not.toBeNull();
    expect(trigger?.textContent?.trim()).toBe("");
    expect(trigger?.getAttribute("data-orchestration-squad")).toBe("off");
    expect(trigger?.getAttribute("data-composer-squad-picker")).toBe("true");

    trigger?.click();

    await vi.waitFor(() => {
      const options = document.querySelectorAll("[data-squad-option]");
      expect(options.length).toBe(ORCHESTRATION_SQUADS.length);
    });

    const liangyiOption = document.querySelector<HTMLButtonElement>(
      'button[data-squad-option="liangyi"]',
    );
    expect(liangyiOption).not.toBeNull();
    liangyiOption?.click();

    expect(onSquadChange).toHaveBeenCalledWith("liangyi");

    await screen.rerender(renderPicker("liangyi"));
    const updatedTrigger = screen.container.querySelector<HTMLButtonElement>(
      'button[data-composer-shortcut="composer.squad"]',
    );
    expect(updatedTrigger?.getAttribute("data-orchestration-squad")).toBe("liangyi");
    expect(updatedTrigger?.textContent?.trim()).toBe("");
    expect(updatedTrigger?.className).toContain("text-foreground");

    updatedTrigger?.click();

    await vi.waitFor(() => {
      const preview = document.querySelector("[data-squad-preview]");
      expect(preview?.getAttribute("data-squad-preview")).toBe("liangyi");
    });
  });
});
