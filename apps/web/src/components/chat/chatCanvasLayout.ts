import {
  clampPreviewMiniPlayerPosition,
  PREVIEW_MINI_PLAYER_MIN_SIZE,
  resolvePreviewMiniPlayerFrame,
  type PreviewMiniPlayerFrame,
  type PreviewMiniPlayerObstacles,
} from "../preview/previewMiniPlayerLayout";
import type { PreviewMiniPlayerPosition, PreviewMiniPlayerSize } from "~/previewMiniPlayerStore";

export interface ChatCanvasPreview {
  readonly key: string;
  readonly width: number | null;
  readonly position: PreviewMiniPlayerPosition | null;
  readonly source: PreviewMiniPlayerSize;
}

const GAP = 12;
export const DETAILS_CARD_CLEARANCE = 32;
// 12px bubble-to-avatar gap + 28px avatar + 24px breathing room before the floating details card.
export const AVATAR_DETAILS_CARD_EXTRA_CLEARANCE = 32;
const AVATAR_MIN_LEFT_MARGIN = 80;
const DETAILS_CARD_VISUAL_CENTER_OFFSET = 28;

export function resolveChatCanvasLayout({
  container,
  preview,
  padding = 48,
  maxChatWidth = 768,
  maxHtmlPreviewWidth = maxChatWidth,
  minChatWidth = 640,
  composerHeight = 0,
  detailsCard = null,
  findBar = null,
  avatarRightClearance = 0,
}: {
  container: PreviewMiniPlayerSize;
  preview: ChatCanvasPreview | null;
  padding?: number;
  maxChatWidth?: number;
  maxHtmlPreviewWidth?: number;
  minChatWidth?: number;
  composerHeight?: number;
  detailsCard?: PreviewMiniPlayerObstacles["detailsCard"];
  findBar?: PreviewMiniPlayerObstacles["detailsCard"];
  avatarRightClearance?: number;
}) {
  const centeredWidth = Math.max(0, Math.min(maxChatWidth, container.width - padding * 2));
  const baseLaneRight = detailsCard
    ? detailsCard.left - DETAILS_CARD_CLEARANCE
    : container.width - padding;
  const normalWidth = Math.max(0, Math.min(centeredWidth, baseLaneRight - padding));
  const canvasCenterLeft = (container.width - normalWidth) / 2;
  // Center within the unobstructed visual span (0..detailsCard.left) with a gentle +28px optical
  // nudge toward the full-canvas center so left-aligned assistant copy stays balanced.
  const visualCenterLeft = detailsCard
    ? Math.min(
        canvasCenterLeft,
        (detailsCard.left - normalWidth) / 2 + DETAILS_CARD_VISUAL_CENTER_OFFSET,
      )
    : canvasCenterLeft;
  const baseNormalLeft = Math.max(padding, Math.min(visualCenterLeft, baseLaneRight - normalWidth));
  // Shift the lane left only within spare left margin so outer avatars clear the details card
  // without compressing the reading column or crowding the left minimap rail.
  const currentDetailsClearance = detailsCard
    ? detailsCard.left - (baseNormalLeft + normalWidth)
    : Number.POSITIVE_INFINITY;
  const neededAvatarShift = Math.max(
    0,
    DETAILS_CARD_CLEARANCE + avatarRightClearance - currentDetailsClearance,
  );
  const avatarShift =
    detailsCard && neededAvatarShift > 0
      ? Math.max(0, Math.min(neededAvatarShift, baseNormalLeft - AVATAR_MIN_LEFT_MARGIN))
      : 0;
  const normalLeft = baseNormalLeft - avatarShift;
  const laneRight = detailsCard ? baseLaneRight - avatarShift : baseLaneRight;
  let chat = {
    left: normalLeft,
    width: normalWidth,
    insetStart: 0,
    insetEnd: Math.max(0, container.width - normalLeft * 2 - normalWidth),
  };
  let frame: PreviewMiniPlayerFrame | null = null;
  let overlapsChat = false;
  if (preview && container.width > 0 && container.height > 0) {
    const explicitlySized = preview.width !== null;
    const canReflowChat =
      normalWidth === centeredWidth &&
      container.width > padding + minChatWidth + PREVIEW_MINI_PLAYER_MIN_SIZE.width + GAP * 2;
    const dragObstacle =
      detailsCard && findBar
        ? {
            left: Math.min(detailsCard.left, findBar.left),
            right: Math.max(detailsCard.right, findBar.right),
            bottom: Math.max(detailsCard.bottom, findBar.bottom),
          }
        : (detailsCard ?? findBar);
    frame = resolvePreviewMiniPlayerFrame({
      ...preview,
      container,
      ...(preview.position === null && preview.width === null && dragObstacle
        ? { obstacles: { detailsCard: dragObstacle, composer: null } }
        : {}),
    });
    // Reserve a chat lane only if the preview still has room to drag.
    const minimumPreviewX =
      explicitlySized ||
      !canReflowChat ||
      container.width <= padding + minChatWidth + frame.width + GAP * 2
        ? GAP
        : padding + minChatWidth + GAP;
    if (preview.position === null) frame = { ...frame, y: container.height - frame.height - GAP };
    if (explicitlySized && composerHeight > 0) {
      const laneWidth = Math.min(normalWidth, minChatWidth);
      const transitionWidth = Math.max(GAP, normalWidth - laneWidth);
      const lift = Math.min(
        1,
        Math.max(0, (padding + normalWidth + GAP - frame.x) / transitionWidth),
      );
      if (lift > 0) {
        frame = resolvePreviewMiniPlayerFrame({
          width: frame.width,
          position: frame,
          source: preview.source,
          container: {
            ...container,
            height: Math.max(GAP * 2 + 1, container.height - composerHeight * lift),
          },
        });
      }
    }
    const findBarObstacles = findBar ? { detailsCard: findBar, composer: null } : undefined;
    const preferredFrame = {
      ...frame,
      ...clampPreviewMiniPlayerPosition(frame, container, frame, findBarObstacles, minimumPreviewX),
    };
    const cardObstacle = preview.position === null ? dragObstacle : findBar;
    frame = {
      ...frame,
      ...clampPreviewMiniPlayerPosition(
        frame,
        container,
        frame,
        { detailsCard: cardObstacle, composer: null },
        minimumPreviewX,
      ),
    };
    const laneAt = (left: number, width: number) => ({
      left,
      width,
      insetStart: left - padding,
      insetEnd: Math.max(0, container.width - padding - left - width),
    });
    const chatBeside = (player: PreviewMiniPlayerFrame) => {
      const normalRight = normalLeft + normalWidth;
      if (player.x >= normalRight + GAP) return chat;
      if (!canReflowChat) return null;
      const width = Math.min(maxChatWidth, player.x - GAP - padding);
      if (width < minChatWidth) {
        const start = player.x + player.width + GAP;
        if (start <= normalLeft) return chat;
        const endWidth = Math.min(maxChatWidth, laneRight - start);
        return endWidth >= minChatWidth ? laneAt(start, endWidth) : null;
      }
      const left = Math.min(normalLeft, player.x - GAP - width);
      return {
        left,
        width,
        insetStart: 0,
        insetEnd: Math.max(0, container.width - left * 2 - width),
      };
    };
    let nextChat = chatBeside(frame);
    if (!nextChat && detailsCard) {
      nextChat = chatBeside(preferredFrame);
      if (nextChat) frame = preferredFrame;
    }
    if (nextChat) chat = nextChat;
    else overlapsChat = true;
    if (overlapsChat && explicitlySized && canReflowChat) {
      const width = Math.min(normalWidth, minChatWidth);
      const previewOnLeft = frame.x + frame.width / 2 < (padding + laneRight) / 2;
      chat = laneAt(previewOnLeft ? laneRight - width : padding, width);
    } else if (overlapsChat) {
      const obstacles = {
        detailsCard: cardObstacle,
        composer: { left: chat.left, right: chat.left + chat.width, height: composerHeight },
      };
      frame = resolvePreviewMiniPlayerFrame({ ...preview, container, obstacles });
      frame = {
        ...frame,
        ...clampPreviewMiniPlayerPosition(
          preview.position ?? { x: frame.x, y: container.height - frame.height - GAP },
          container,
          frame,
          obstacles,
          minimumPreviewX,
        ),
      };
      if (
        frame.x < obstacles.composer.right &&
        frame.x + frame.width > obstacles.composer.left &&
        frame.y + frame.height > container.height - composerHeight
      ) {
        frame = {
          ...frame,
          ...clampPreviewMiniPlayerPosition(
            frame,
            container,
            frame,
            { composer: obstacles.composer, detailsCard: findBar },
            minimumPreviewX,
          ),
        };
      }
    }
  }
  const overlapsDetailsCard = Boolean(
    frame &&
    detailsCard &&
    frame.x < detailsCard.right &&
    frame.x + frame.width > detailsCard.left &&
    frame.y < detailsCard.bottom,
  );
  // A wider HTML preview stays centered on the chat column while that fits, and
  // clear of the details card and a mini player on either side of the chat column.
  const playerOnLeft = frame !== null && frame.x + frame.width + GAP <= chat.left;
  const laneStart = frame && playerOnLeft ? frame.x + frame.width + GAP : padding;
  const laneEnd = frame && !playerOnLeft ? Math.min(laneRight, frame.x - GAP) : laneRight;
  const htmlPreviewWidth = overlapsChat ? 0 : Math.min(maxHtmlPreviewWidth, laneEnd - laneStart);
  const htmlPreview =
    htmlPreviewWidth > chat.width
      ? {
          left: Math.max(
            laneStart,
            Math.min(chat.left + (chat.width - htmlPreviewWidth) / 2, laneEnd - htmlPreviewWidth),
          ),
          width: htmlPreviewWidth,
        }
      : { left: chat.left, width: chat.width };
  return { chat, htmlPreview, frame, overlapsChat, overlapsDetailsCard };
}
