import "~/index.css";

import { useState } from "react";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { CommandPaletteContent } from "./CommandPaletteContent";
import { CommandDialog, CommandDialogPopup, CommandItem, CommandList } from "./ui/command";

function SubmenuPalette() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <CommandDialog open={open} onOpenChange={setOpen}>
        <CommandDialogPopup aria-label="Command palette">
          <CommandPaletteContent
            items={["Project A"]}
            inputProps={{
              placeholder: "Search projects",
              startAddon: (
                <button type="button" aria-label="Back">
                  Back
                </button>
              ),
            }}
          >
            <CommandList>
              {(item: string) => <CommandItem value={item}>{item}</CommandItem>}
            </CommandList>
          </CommandPaletteContent>
        </CommandDialogPopup>
      </CommandDialog>
    </>
  );
}

describe("CommandPaletteContent", () => {
  it("focuses the search input, not the Back button, when it opens into a submenu", async () => {
    await using _screen = await render(<SubmenuPalette />);

    await userEvent.click(page.getByRole("button", { name: "Open" }));

    await expect.element(page.getByPlaceholder("Search projects")).toHaveFocus();
  });

  it("centers the dialog viewport over the primary conversation pane when present", async () => {
    await using _screen = await render(
      <>
        <div
          data-workspace-area="conversation"
          style={{ position: "fixed", left: "240px", top: 0, width: "640px", height: "600px" }}
        />
        <div data-side-chat-pane="side-1">
          <div
            data-workspace-area="conversation"
            style={{ position: "fixed", left: "880px", top: 0, width: "500px", height: "600px" }}
          />
        </div>
        <SubmenuPalette />
      </>,
    );

    await userEvent.click(page.getByRole("button", { name: "Open" }));

    const viewport = document.querySelector<HTMLElement>('[data-slot="command-dialog-viewport"]');
    expect(viewport).not.toBeNull();
    expect(viewport?.style.left).toBe("240px");
    expect(viewport?.style.width).toBe("640px");
  });
});
