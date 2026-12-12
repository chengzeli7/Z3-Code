import { describe, expect, it } from "vite-plus/test";

import {
  clampPreviewMiniPlayerPosition,
  PREVIEW_MINI_PLAYER_EDGE_GAP,
  type PreviewMiniPlayerObstacles,
  resizePreviewMiniPlayer,
  resolvePreviewMiniPlayerFrame,
} from "./previewMiniPlayerLayout";

const container = { width: 1_000, height: 700 };
const source = { width: 1_600, height: 1_000 };
const gap = PREVIEW_MINI_PLAYER_EDGE_GAP;
const composer = { left: 100, right: 900, height: 150 };
const obstacles: PreviewMiniPlayerObstacles = { composer, detailsCard: null };
const tallComposer: PreviewMiniPlayerObstacles = {
  composer: { ...composer, height: 300 },
  detailsCard: null,
};
const detailsCard = { left: 680, right: 988, bottom: 260 };
const withCard: PreviewMiniPlayerObstacles = { composer, detailsCard };

describe("resolvePreviewMiniPlayerFrame", () => {
  it("fits a portrait phone's default preview inside the default box", () => {
    expect(
      resolvePreviewMiniPlayerFrame({
        width: null,
        position: null,
        source: { width: 390, height: 844 },
        container,
      }),
    ).toMatchObject({ width: 240, height: 519 });
  });

  it("shrinks to the space above the composer without losing the stored width", () => {
    const frame = resolvePreviewMiniPlayerFrame({
      width: 800,
      position: { x: 100, y: 80 },
      source,
      container,
      obstacles: tallComposer,
    });
    expect(frame).toEqual({ x: 100, y: PREVIEW_MINI_PLAYER_EDGE_GAP, width: 602, height: 376 });
  });

  it("fits a default-size player between the find bar and the composer", () => {
    const frame = (position: { x: number; y: number } | null, findBarBottom = 100) =>
      resolvePreviewMiniPlayerFrame({
        width: null,
        position,
        source: { width: 390, height: 844 },
        container,
        obstacles: {
          ...tallComposer,
          detailsCard: { left: 100, right: 988, bottom: findBarBottom },
        },
      });
    expect(frame({ x: 600, y: 300 })).toEqual({ x: 600, y: 100 + gap, width: 128, height: 276 });
    expect(frame(null)).toEqual({ x: 860, y: 100 + gap, width: 128, height: 276 });
    expect(frame({ x: 600, y: 300 }, 300)).toMatchObject({ width: 148, height: 320 });
  });
});

describe("resizePreviewMiniPlayer", () => {
  const start = { x: 300, y: 200, width: 320, height: 200 };

  it("projects corner motion onto the aspect-ratio diagonal", () => {
    expect(
      resizePreviewMiniPlayer({
        start,
        direction: "southeast",
        delta: { x: 20, y: 100 },
        source,
        container,
      }),
    ).toEqual({ x: 300, y: 200, width: 379, height: 237 });
  });

  it("stops at the container edge in the drag direction", () => {
    expect(
      resizePreviewMiniPlayer({
        start: { x: 600, y: 12, width: 320, height: 200 },
        direction: "east",
        delta: { x: 500, y: 0 },
        source,
        container,
      }),
    ).toEqual({ x: 600, y: 12, width: 388, height: 243 });
  });

  it("shifts the player when the free axis would overflow", () => {
    expect(
      resizePreviewMiniPlayer({
        start: { x: 12, y: 400, width: 320, height: 200 },
        direction: "east",
        delta: { x: 300, y: 0 },
        source,
        container,
      }),
    ).toEqual({ x: 12, y: 300, width: 620, height: 388 });
  });

  it("lets a player beside a tall composer keep its height on an edge drag", () => {
    const phone = { width: 390, height: 844 };
    const start = { x: 12, y: 100, width: 240, height: 519 };
    const beside = { composer: { left: 300, right: 900, height: 300 }, detailsCard: null };
    expect(
      resizePreviewMiniPlayer({
        start,
        direction: "east",
        delta: { x: 10, y: 0 },
        source: phone,
        container,
        obstacles: beside,
      }),
    ).toEqual({ x: 12, y: 100, width: 250, height: 541 });
    expect(
      resizePreviewMiniPlayer({
        start: { ...start, x: 400 },
        direction: "east",
        delta: { x: 10, y: 0 },
        source: phone,
        container,
        obstacles: beside,
      }),
    ).toMatchObject({ height: 376 });
  });

  it("stops growing downward at the composer beneath the player's columns", () => {
    expect(
      resizePreviewMiniPlayer({
        start: { x: 300, y: 100, width: 320, height: 200 },
        direction: "south",
        delta: { x: 0, y: 400 },
        source,
        container,
        obstacles: tallComposer,
      }),
    ).toEqual({ x: 300, y: 100, width: 461, height: 288 });
  });
});

describe("resolvePreviewMiniPlayerFrame with the details card", () => {
  it("opens under the inline details card with right edges aligned", () => {
    expect(
      resolvePreviewMiniPlayerFrame({
        width: null,
        position: null,
        source,
        container,
        obstacles: withCard,
      }),
    ).toEqual({ x: 988 - 320, y: 260 + gap, width: 320, height: 200 });
  });

  it("opens left of the card when it cannot fit beneath it", () => {
    const tallCard = { ...withCard, detailsCard: { ...detailsCard, bottom: 480 } };
    expect(
      resolvePreviewMiniPlayerFrame({
        width: null,
        position: null,
        source,
        container,
        obstacles: tallCard,
      }),
    ).toEqual({ x: 680 - gap - 320, y: 700 - 150 - gap - 200, width: 320, height: 200 });
  });

  it("scales a portrait device preview to sit beneath a tall details card instead of jumping left", () => {
    const phone = { width: 1_080, height: 2_400 };
    const tallDetailsCard = { left: 988, right: 1_268, bottom: 390 };
    const frame = resolvePreviewMiniPlayerFrame({
      width: null,
      position: null,
      source: phone,
      container: { width: 1_280, height: 880 },
      obstacles: { composer: null, detailsCard: tallDetailsCard },
    });
    expect(frame.x + frame.width).toBe(tallDetailsCard.right);
    expect(frame.y).toBeGreaterThanOrEqual(tallDetailsCard.bottom + gap);
    expect(frame.y + frame.height).toBeLessThanOrEqual(880 - gap);
    expect(frame.width).toBe(210);
    expect(frame.height).toBe(466);
  });

  it("keeps a stored player's size when the card covers its columns", () => {
    const frame = resolvePreviewMiniPlayerFrame({
      width: 480,
      position: { x: 700, y: 280 },
      source,
      container,
      obstacles: withCard,
    });
    expect(frame).toEqual({
      x: 680 - gap - 480,
      y: 700 - 150 - gap - 300,
      width: 480,
      height: 300,
    });
  });
});

describe("clampPreviewMiniPlayerPosition", () => {
  it("slides sideways past the composer when that is the shorter move", () => {
    expect(
      clampPreviewMiniPlayerPosition(
        { x: 850, y: 500 },
        container,
        { width: 60, height: 150 },
        obstacles,
      ),
    ).toEqual({ x: composer.right + gap, y: 500 });
  });
});
