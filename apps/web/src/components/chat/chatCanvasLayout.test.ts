import { describe, expect, it } from "vite-plus/test";
import {
  AVATAR_DETAILS_CARD_EXTRA_CLEARANCE,
  resolveChatCanvasLayout,
  type ChatCanvasPreview,
} from "./chatCanvasLayout";

const preview: ChatCanvasPreview = {
  key: "browser:one",
  width: null,
  position: null,
  source: { width: 1600, height: 1000 },
};
const resolve = (width: number, player: ChatCanvasPreview | null = preview, height = 900) =>
  resolveChatCanvasLayout({ container: { width, height }, preview: player, composerHeight: 180 });
const expectClear = (result: ReturnType<typeof resolve>) => {
  const frame = result.frame!;
  const chat = result.chat;
  expect(frame.x + frame.width <= chat.left - 12 || frame.x >= chat.left + chat.width + 12).toBe(
    true,
  );
};

describe("chat canvas layout", () => {
  it.each([{ canvasWidth: 744, previewWidth: 240 }])(
    "keeps chat fixed with a $previewWidth preview in a compact $canvasWidth pixel canvas",
    ({ canvasWidth, previewWidth }) => {
      const original = resolve(canvasWidth, null).chat;
      for (const x of [12, canvasWidth / 2, canvasWidth - 252]) {
        const result = resolve(canvasWidth, {
          ...preview,
          width: previewWidth,
          position: { x, y: 200 },
          source: { width: 390, height: 844 },
        });
        expect(result.chat).toEqual(original);
        expect(result.overlapsChat).toBe(true);
      }
    },
  );

  it("reflows chat once the canvas has room for the minimum side-by-side layout", () => {
    const result = resolve(953, {
      ...preview,
      width: 240,
      position: { x: 701, y: 200 },
    });
    expect(result.chat).toMatchObject({ left: 48, width: 641 });
    expectClear(result);
    const at = (width: number, x: number) =>
      resolve(width, { ...preview, width: 240, position: { x, y: 200 } });
    expect(at(953, 12).chat).toEqual({ left: 264, width: 641, insetStart: 216, insetEnd: 0 });
    expectClear(at(953, 12));
    expect(at(953, 300).chat).toEqual({ left: 265, width: 640, insetStart: 217, insetEnd: 0 });
    expect(at(1600, 12).chat).toEqual(resolve(1600, null).chat);
  });
  it.each([900])("allows dragging across a %spx chat canvas", (width) => {
    const start = resolve(width, { ...preview, position: { x: width - 332, y: 200 } }).frame!;
    const moved = resolve(width, {
      ...preview,
      position: { x: start.x - 300, y: start.y },
    });
    expect(moved.frame).toEqual({ ...start, x: start.x - 300 });
    const returned = resolve(width, {
      ...preview,
      position: { x: start.x, y: start.y },
    });
    expect(returned.frame).toEqual(start);
  });
  it("stops leftward dragging before the player can push chat to the right", () => {
    const centered = resolve(1344, null).chat;
    for (const x of [1100, 800, 700, 600, 400, 12, -100]) {
      const result = resolve(1344, { ...preview, position: { x, y: 500 } });
      expect(result.frame!.x).toBeGreaterThanOrEqual(700);
      expect(result.chat.left).toBeLessThanOrEqual(centered.left);
      expect(result.chat.insetStart).toBe(0);
      expect(result.chat.width).toBeGreaterThanOrEqual(640);
      expectClear(result);
    }
    expect(resolve(1344, { ...preview, position: { x: 12, y: 500 } }).frame!.x).toBe(700);
  });
  it("keeps a dragged player above the composer when no readable lane fits beside it", () => {
    const result = resolve(1000, { ...preview, position: { x: 12, y: 700 } });
    expect(result.chat).toEqual(resolve(1000, null).chat);
    expect(result.frame!.x).toBe(12);
    expect(result.frame!.y + result.frame!.height).toBeLessThanOrEqual(708);
  });
  it("fits an auto-placed portrait device directly under a tall details card", () => {
    const detailsCard = { left: 988, right: 1268, bottom: 390 };
    const result = resolveChatCanvasLayout({
      container: { width: 1280, height: 880 },
      maxChatWidth: 736,
      composerHeight: 180,
      detailsCard,
      preview: {
        key: "device:host:pixel",
        width: null,
        position: null,
        source: { width: 1080, height: 2400 },
      },
    });
    expect(result.frame).toEqual({ x: 1058, y: 402, width: 210, height: 466 });
    expect(result.frame!.x + result.frame!.width).toBe(detailsCard.right);
    expect(result.frame!.y).toBeGreaterThanOrEqual(detailsCard.bottom + 12);
    expect(result.overlapsDetailsCard).toBe(false);
    expect(result.overlapsChat).toBe(false);
    expectClear(result);
  });
});

describe("html preview lane", () => {
  const wide = (
    width: number,
    options: Partial<Parameters<typeof resolveChatCanvasLayout>[0]> = {},
    maxHtmlPreviewWidth = 1152,
  ) =>
    resolveChatCanvasLayout({
      container: { width, height: 900 },
      preview: null,
      maxChatWidth: 736,
      maxHtmlPreviewWidth,
      composerHeight: 180,
      ...options,
    });
  it("widens around a chat column that stays where it was", () => {
    const result = wide(1600);
    expect(result.chat).toEqual(wide(1600, {}, 736).chat);
    expect(result.htmlPreview).toEqual({ left: 224, width: 1152 });
    expect(wide(1200).htmlPreview).toEqual({ left: 48, width: 1104 });
    expect(wide(1600, {}, 1600).htmlPreview).toEqual({ left: 48, width: 1504 });
  });
  it("widens after a player on the left of chat", () => {
    const result = wide(1600, { preview: { ...preview, width: 240, position: { x: 12, y: 200 } } });
    const frame = result.frame!;
    expect(frame.x + frame.width).toBeLessThan(result.chat.left);
    expect(result.htmlPreview.width).toBeGreaterThan(result.chat.width);
    expect(result.htmlPreview.left).toBeGreaterThanOrEqual(frame.x + frame.width + 12);
  });
});

describe("workspace card beside chat", () => {
  const withCard = (width: number, player: ChatCanvasPreview | null = null, maxChatWidth = 736) =>
    resolveChatCanvasLayout({
      container: { width, height: 900 },
      maxChatWidth,
      composerHeight: 180,
      detailsCard: { left: width - 292, right: width - 12, bottom: 400 },
      preview: player,
    });
  it("centers chat inside the visual span left of the details card with a +28px optical nudge", () => {
    const result = withCard(1500);
    // detailsCard.left = 1208 -> visual center 236 + 28px optical nudge = 264 (< full-canvas center 382).
    expect(result.chat).toEqual({ left: 264, width: 736, insetStart: 0, insetEnd: 236 });
    expect(result.chat.left).toBeLessThan(382);
    expect(1208 - (result.chat.left + result.chat.width)).toBe(208);
  });
  it("centers across the full canvas width when no details card is present", () => {
    const withoutCard = resolveChatCanvasLayout({
      container: { width: 1500, height: 900 },
      maxChatWidth: 736,
      composerHeight: 180,
      detailsCard: null,
      preview: null,
    });
    expect(withoutCard.chat).toEqual({ left: 382, width: 736, insetStart: 0, insetEnd: 0 });
  });
  it("narrows chat only after it reaches the left padding", () => {
    expect(withCard(1108).chat).toMatchObject({ left: 48, width: 736 });
    expect(withCard(1028).chat).toEqual({ left: 48, width: 656, insetStart: 0, insetEnd: 276 });
    expect(withCard(1012).chat).toMatchObject({ left: 48, width: 640 });
  });
  it("keeps avatar clearance balanced and shifts within spare left margin when needed", () => {
    const medium = resolveChatCanvasLayout({
      container: { width: 1220, height: 900 },
      maxChatWidth: 736,
      composerHeight: 180,
      detailsCard: { left: 928, right: 1208, bottom: 400 },
      preview: null,
    });
    const mediumWithAvatar = resolveChatCanvasLayout({
      container: { width: 1220, height: 900 },
      maxChatWidth: 736,
      composerHeight: 180,
      detailsCard: { left: 928, right: 1208, bottom: 400 },
      preview: null,
      avatarRightClearance: AVATAR_DETAILS_CARD_EXTRA_CLEARANCE,
    });
    // detailsCard.left = 928 -> 96 + 28 = 124; right gap 68px already clears 32 + 32 = 64px.
    expect(medium.chat).toMatchObject({ left: 124, width: 736 });
    expect(mediumWithAvatar.chat).toMatchObject({ left: 124, width: 736 });

    // Tighter width: nudged position (109) leaves 53px right clearance, so avatars pull it back 11px to 98px (64px clearance).
    const tighterWithAvatar = resolveChatCanvasLayout({
      container: { width: 1190, height: 900 },
      maxChatWidth: 736,
      composerHeight: 180,
      detailsCard: { left: 898, right: 1178, bottom: 400 },
      preview: null,
      avatarRightClearance: AVATAR_DETAILS_CARD_EXTRA_CLEARANCE,
    });
    expect(tighterWithAvatar.chat).toMatchObject({ left: 98, width: 736 });
    expect(898 - (tighterWithAvatar.chat.left + tighterWithAvatar.chat.width)).toBe(64);

    // Ultrawide keeps the +28px optical nudge with zero extra avatar shift.
    const ultrawide = resolveChatCanvasLayout({
      container: { width: 1500, height: 900 },
      maxChatWidth: 736,
      composerHeight: 180,
      detailsCard: { left: 1208, right: 1488, bottom: 400 },
      preview: null,
      avatarRightClearance: AVATAR_DETAILS_CARD_EXTRA_CLEARANCE,
    });
    expect(ultrawide.chat).toEqual({ left: 264, width: 736, insetStart: 0, insetEnd: 236 });
  });

  it("keeps chat inside its lane beside a resized preview on the left", () => {
    const player = { ...preview, width: 240, position: { x: 12, y: 200 } };
    expect(withCard(1228, player).chat).toEqual({
      left: 264,
      width: 640,
      insetStart: 216,
      insetEnd: 276,
    });
  });
});
