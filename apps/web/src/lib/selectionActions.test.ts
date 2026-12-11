import { describe, expect, it } from "vite-plus/test";
import { resolveSelectionLineAnchors, resolveSelectionToolbarPosition } from "./selectionActions";

describe("resolveSelectionLineAnchors", () => {
  it("tracks first and last visible line horizontal centers independently", () => {
    const anchors = resolveSelectionLineAnchors(
      [
        { left: 420, right: 640, top: 200, bottom: 220 },
        { left: 100, right: 260, top: 224, bottom: 244 },
      ],
      { left: 100, right: 640, top: 200, bottom: 244 },
    );
    expect(anchors).toEqual({
      topCenterX: 530,
      bottomCenterX: 180,
    });
  });

  it("falls back to bounding rect center when line rects are empty", () => {
    const anchors = resolveSelectionLineAnchors(
      [{ left: 100, right: 100, top: 200, bottom: 220 }],
      { left: 300, right: 500, top: 200, bottom: 220 },
    );
    expect(anchors).toEqual({
      topCenterX: 400,
      bottomCenterX: 400,
    });
  });
});

describe("resolveSelectionToolbarPosition", () => {
  const bounds = { left: 100, right: 800, top: 60, bottom: 700 };
  const viewport = { width: 1200, height: 800 };
  const size = { width: 180, height: 36 };

  it("centers the toolbar above the selected words instead of pinning to the message edge", () => {
    const pos = resolveSelectionToolbarPosition({
      bounds,
      viewport,
      size,
      selection: { left: 440, right: 560, top: 260, bottom: 280 },
      topAnchorCenterX: 500,
      bottomAnchorCenterX: 500,
    });
    expect(pos).toEqual({
      x: 410,
      y: 216,
    });
  });

  it("tracks the bottom line center when flipped below near the top edge", () => {
    const pos = resolveSelectionToolbarPosition({
      bounds,
      viewport,
      size,
      selection: { left: 120, right: 660, top: 70, bottom: 118 },
      topAnchorCenterX: 560,
      bottomAnchorCenterX: 240,
    });
    expect(pos).toEqual({
      x: 150,
      y: 126,
    });
  });

  it("clamps inside bounds when selecting words near the right edge", () => {
    const pos = resolveSelectionToolbarPosition({
      bounds,
      viewport,
      size,
      selection: { left: 720, right: 790, top: 260, bottom: 280 },
      topAnchorCenterX: 755,
      bottomAnchorCenterX: 755,
    });
    expect(pos).toEqual({
      x: 612,
      y: 216,
    });
  });
});
