import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../test/render";
import { AppAtomRegistryProvider } from "../rpc/atomRegistry";
import { FileChip, ImageChipButton } from "./contextChipParts";

describe("FileChip", () => {
  it("names a file where it sits in the text, without a thumbnail or its size", async () => {
    await using screen = await render(
      <AppAtomRegistryProvider>
        <FileChip
          name="logo.svg"
          isVideo={false}
          accessibleLabel="File attachment, logo.svg, 1 KB"
          tooltip={"logo.svg\n1 KB"}
          onOpen={() => {}}
        />
      </AppAtomRegistryProvider>,
    );
    const chip = screen.getByRole("button", { name: "File attachment, logo.svg, 1 KB" });
    await expect.element(chip).toBeVisible();
    expect(chip.element().textContent).toBe("logo.svg");
    expect(screen.container.querySelector("img")).toBeNull();
  });

  it("keeps the upload status in its accessible label", async () => {
    await using screen = await render(
      <AppAtomRegistryProvider>
        <FileChip
          name="logo.svg"
          isVideo={false}
          error
          accessibleLabel="Retry upload for logo.svg"
          suffix="upload failed"
          tooltip="logo.svg"
          onOpen={() => {}}
        />
      </AppAtomRegistryProvider>,
    );
    await expect
      .element(screen.getByRole("button", { name: "Retry upload for logo.svg, upload failed" }))
      .toBeInTheDocument();
  });
});

describe("ImageChipButton", () => {
  it("keeps the upload status in its accessible label", async () => {
    await using screen = await render(
      <AppAtomRegistryProvider>
        <ImageChipButton name="photo.png" size="1 KB" suffix="upload failed" onClick={() => {}} />
      </AppAtomRegistryProvider>,
    );
    await expect
      .element(
        screen.getByRole("button", { name: "Image attachment, photo.png, 1 KB, upload failed" }),
      )
      .toBeInTheDocument();
  });

  it("shows the thumbnail preview, size, and falls back to the image icon on load error", async () => {
    const onPreviewError = vi.fn();
    const previewUrl =
      "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
    await using screen = await render(
      <AppAtomRegistryProvider>
        <ImageChipButton
          name="screenshot.png"
          previewUrl={previewUrl}
          size="1.4 MB"
          onPreviewError={onPreviewError}
          onClick={() => {}}
        />
      </AppAtomRegistryProvider>,
    );
    const chip = screen.getByRole("button", {
      name: "Image attachment, screenshot.png, 1.4 MB",
    });
    await expect.element(chip).toBeVisible();
    expect(chip.element().textContent).toContain("screenshot.png");
    expect(chip.element().textContent).toContain("1.4 MB");
    expect(chip.element().className).toContain("--context-chip-image");
    expect(chip.element().className).not.toMatch(/\bborder\b/);
    expect(chip.element().className).toContain("hover:enabled:bg-(--context-chip-ink)/10");
    const sizeSpan = [...chip.element().querySelectorAll("span")].find(
      (node) => node.textContent === "1.4 MB",
    );
    expect(sizeSpan?.className).toContain("font-normal");
    expect(sizeSpan?.className).toContain("tabular-nums");
    expect(sizeSpan?.className).toContain("text-muted-foreground/80");

    const img = chip.element().querySelector("img");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toBe(previewUrl);

    img?.dispatchEvent(new Event("error"));
    await vi.waitFor(() => {
      expect(onPreviewError).toHaveBeenCalledTimes(1);
      expect(chip.element().querySelector("img")).toBeNull();
      expect(chip.element().querySelector("svg")).not.toBeNull();
    });
  });
});
