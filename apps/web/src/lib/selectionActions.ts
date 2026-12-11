export const SELECTION_MULTI_CLICK_INTERVAL_MS = 500;
const SELECTION_SCROLL_SETTLE_MS = 150;
const SELECTION_TOOLBAR_GAP = 8;
const SELECTION_TOOLBAR_MARGIN = 8;
const SELECTION_LINE_EPSILON_PX = 4;

type SelectionToolbarSpace = {
  bounds: SelectionRect;
  viewport: { width: number; height: number };
};

/** The widest a selection toolbar can be inside the visible part of `bounds`. */
export function resolveSelectionToolbarMaxWidth({ bounds, viewport }: SelectionToolbarSpace) {
  const width = Math.min(bounds.right, viewport.width) - Math.max(bounds.left, 0);
  return Math.max(0, width - 2 * SELECTION_TOOLBAR_MARGIN);
}

/**
 * Computes horizontal center points for the first and last visible lines of a selection so the
 * toolbar tracks the selected words whether it sits above or flips below.
 */
export function resolveSelectionLineAnchors(
  rects: ReadonlyArray<SelectionRect>,
  fallback: SelectionRect,
): { topCenterX: number; bottomCenterX: number } {
  const valid = rects.filter((rect) => rect.right > rect.left && rect.bottom > rect.top);
  if (valid.length === 0) {
    const center = (fallback.left + fallback.right) / 2;
    return { topCenterX: center, bottomCenterX: center };
  }
  let minTop = Infinity;
  let maxBottom = -Infinity;
  for (const rect of valid) {
    if (rect.top < minTop) minTop = rect.top;
    if (rect.bottom > maxBottom) maxBottom = rect.bottom;
  }
  let topLeft = Infinity;
  let topRight = -Infinity;
  let bottomLeft = Infinity;
  let bottomRight = -Infinity;
  for (const rect of valid) {
    if (rect.top <= minTop + SELECTION_LINE_EPSILON_PX) {
      if (rect.left < topLeft) topLeft = rect.left;
      if (rect.right > topRight) topRight = rect.right;
    }
    if (rect.bottom >= maxBottom - SELECTION_LINE_EPSILON_PX) {
      if (rect.left < bottomLeft) bottomLeft = rect.left;
      if (rect.right > bottomRight) bottomRight = rect.right;
    }
  }
  return {
    topCenterX: (topLeft + topRight) / 2,
    bottomCenterX: (bottomLeft + bottomRight) / 2,
  };
}

/**
 * Places a selection toolbar centered over the selected words (tracking the top line when above,
 * or the bottom line if flipped below). Falls back to `anchorLeft` if provided without centers.
 * Always stays inside `bounds` and the window.
 */
export function resolveSelectionToolbarPosition(
  options: SelectionToolbarSpace & {
    selection: { top: number; bottom: number; left?: number; right?: number };
    anchorLeft?: number;
    topAnchorCenterX?: number;
    bottomAnchorCenterX?: number;
    size: { width: number; height: number };
  },
) {
  const { bounds, selection, anchorLeft, topAnchorCenterX, bottomAnchorCenterX, size, viewport } =
    options;
  const minLeft = Math.max(bounds.left, 0) + SELECTION_TOOLBAR_MARGIN;
  const maxLeft = Math.max(
    minLeft,
    Math.min(bounds.right, viewport.width) - SELECTION_TOOLBAR_MARGIN - size.width,
  );
  const minTop = Math.max(bounds.top, 0) + SELECTION_TOOLBAR_MARGIN;
  const maxTop = Math.min(bounds.bottom, viewport.height) - SELECTION_TOOLBAR_MARGIN - size.height;
  const above = Math.max(selection.top, bounds.top) - SELECTION_TOOLBAR_GAP - size.height;
  const below = Math.min(selection.bottom, bounds.bottom) + SELECTION_TOOLBAR_GAP;
  const placedBelow = above < minTop && below <= maxTop;
  const fallbackCenter =
    selection.left !== undefined && selection.right !== undefined
      ? (selection.left + selection.right) / 2
      : undefined;
  const centerX = placedBelow
    ? (bottomAnchorCenterX ?? topAnchorCenterX ?? fallbackCenter)
    : (topAnchorCenterX ?? bottomAnchorCenterX ?? fallbackCenter);
  const desiredLeft = centerX !== undefined ? centerX - size.width / 2 : (anchorLeft ?? minLeft);
  return {
    x: Math.max(minLeft, Math.min(desiredLeft, maxLeft)),
    // A selection that fills the viewport leaves room on neither side, so the toolbar pins to its top.
    y: above >= minTop ? above : below <= maxTop ? below : minTop,
  };
}

type SelectionRect = { left: number; top: number; right: number; bottom: number };

export function isSelectionRectVisible(rect: SelectionRect, clips: readonly SelectionRect[]) {
  let { left, top, right, bottom } = rect;
  for (const clip of clips) {
    left = Math.max(left, clip.left);
    top = Math.max(top, clip.top);
    right = Math.min(right, clip.right);
    bottom = Math.min(bottom, clip.bottom);
  }
  return right > left && bottom > top;
}

/**
 * Interactive popovers pass getActionElement to keep editing their fields from replacing the
 * captured source selection.
 */
export function observeSelectionActions({
  element,
  getActionElement,
  restoreAfterScroll = false,
  immediateMultiClick = false,
  onSelection,
  onDismiss,
}: {
  element: HTMLElement;
  getActionElement?: () => HTMLElement | null;
  restoreAfterScroll?: boolean;
  /**
   * Show double- and triple-click selections at once instead of waiting out the multi-click
   * interval. The action must then sit clear of the spot where a following click lands.
   */
  immediateMultiClick?: boolean;
  onSelection: () => void;
  onDismiss: (reason: "interaction" | "cancel") => void;
}) {
  const document = element.ownerDocument;
  const view = document.defaultView!;
  let pointerDown = false;
  let gestureActive = false;
  let dismissed = false;
  let restorable = false;
  let timer: number | null = null;
  let frame: number | null = null;

  const isActionTarget = (target: EventTarget | null) =>
    target !== null && (getActionElement?.()?.contains(target as Node) ?? false);

  const cancelPending = () => {
    if (timer !== null) view.clearTimeout(timer);
    if (frame !== null) view.cancelAnimationFrame(frame);
    timer = frame = null;
  };
  const cancel = () => {
    cancelPending();
    pointerDown = gestureActive = false;
    dismissed = true;
    restorable = false;
  };
  const dismiss = () => {
    cancel();
    onDismiss("cancel");
  };
  const onContextMenu = () => {
    cancel();
    onDismiss("interaction");
  };
  const schedule = (delay: number) => {
    restorable = true;
    cancelPending();
    timer = view.setTimeout(() => {
      timer = null;
      frame = view.requestAnimationFrame(() => {
        frame = null;
        onSelection();
      });
    }, delay);
  };
  const onPointerDown = (event: PointerEvent) => {
    if (!event.isPrimary) return;
    if (isActionTarget(event.target)) {
      cancel();
      return;
    }
    cancelPending();
    pointerDown = event.button === 0;
    const inside = element.contains(event.target as Node);
    gestureActive = false;
    dismissed = true;
    restorable = false;
    if (inside) onDismiss("interaction");
    else if (getActionElement?.()) onDismiss("cancel");
  };
  const onSelectionStart = (event: PointerEvent) => {
    if (!event.isPrimary) return;
    const target = event.target as Element | null;
    if (target?.closest("button, [role=button]")) return;
    gestureActive = event.button === 0 && !event.defaultPrevented;
    dismissed = !gestureActive;
  };
  const onPointerUp = (event: PointerEvent) => {
    // Preventing pointerdown (for example on a toolbar) can suppress mouseup.
    if (event.isPrimary && event.button === 0) pointerDown = false;
  };
  const onMouseUp = (event: MouseEvent) => {
    if (event.button !== 0) return;
    pointerDown = false;
    if (!gestureActive) return;
    gestureActive = false;
    schedule(event.detail >= 2 && !immediateMultiClick ? SELECTION_MULTI_CLICK_INTERVAL_MS : 0);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.currentTarget === document && event.composedPath().includes(element)) return;
    if (isActionTarget(event.target) && event.key !== "Escape") return;
    if (event.key === "Escape") {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (getActionElement?.()) {
        event.preventDefault();
        event.stopPropagation();
      }
      dismiss();
    } else if (!pointerDown) {
      cancelPending();
      gestureActive = false;
      dismissed = false;
    }
  };
  const onFocusIn = (event: FocusEvent) => {
    if (isActionTarget(event.target)) cancel();
    else if (!pointerDown && getActionElement?.()) dismiss();
  };
  const onScroll = () => {
    cancelPending();
    // Autoscroll during a drag must not cancel that gesture's eventual release.
    if (!pointerDown) {
      if (restoreAfterScroll && !dismissed && restorable) schedule(SELECTION_SCROLL_SETTLE_MS);
      else dismissed = true;
    }
    onDismiss("cancel");
  };

  document.addEventListener("pointerdown", onPointerDown, true);
  element.addEventListener("pointerdown", onSelectionStart);
  view.addEventListener("pointerup", onPointerUp);
  view.addEventListener("mouseup", onMouseUp);
  view.addEventListener("pointercancel", dismiss);
  element.addEventListener("keydown", onKeyDown);
  document.addEventListener("keydown", onKeyDown);
  document.addEventListener("focusin", onFocusIn);
  element.addEventListener("contextmenu", onContextMenu, true);
  element.addEventListener("scroll", onScroll, true);
  view.addEventListener("blur", dismiss);
  view.addEventListener("resize", dismiss);

  return {
    get pending() {
      return timer !== null || frame !== null;
    },
    cancel,
    selectionChanged() {
      if (isActionTarget(document.activeElement)) return;
      if (pointerDown || gestureActive) {
        onDismiss("cancel");
      } else if (!dismissed && timer === null && frame === null) {
        schedule(0);
      }
    },
    dispose() {
      cancel();
      document.removeEventListener("pointerdown", onPointerDown, true);
      element.removeEventListener("pointerdown", onSelectionStart);
      view.removeEventListener("pointerup", onPointerUp);
      view.removeEventListener("mouseup", onMouseUp);
      view.removeEventListener("pointercancel", dismiss);
      element.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("focusin", onFocusIn);
      element.removeEventListener("contextmenu", onContextMenu, true);
      element.removeEventListener("scroll", onScroll, true);
      view.removeEventListener("blur", dismiss);
      view.removeEventListener("resize", dismiss);
    },
  };
}
