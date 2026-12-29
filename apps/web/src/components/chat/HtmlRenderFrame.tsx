import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import {
  HTML_RENDER_COLUMN_WIDTH,
  HTML_RENDER_FULLSCREEN_PARAM,
  htmlRenderFileName,
  htmlRenderFrameHeight,
  type HtmlRenderReference,
} from "@t3tools/shared/htmlRender";
import {
  mixThemeRgbColors,
  parseThemeColor,
  themeOklchToRgb,
  themeRgbToHexColor,
  THEME_BLACK_FOREGROUND,
} from "@t3tools/shared/themeColors";
import { T, useGT, Var } from "gt-react";
import { Maximize2Icon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useAssetUrlRefresh } from "~/assets/assetUrls";
import { useLongLivedAssetUrl } from "~/assets/longLivedAssetUrls";

import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import { PortalContainerContext, usePortalContainer } from "../ui/portal-container";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { HtmlRenderDialog, HtmlRenderZoom } from "./HtmlRenderDialog";
import { observeResize } from "~/lib/observeResize";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const MIN_URL_LIFE_MS = 5 * 60_000;
const MAX_MEASURED_CONTENT_HEIGHTS = 200;

// The height each render's page last reported, so a remounted frame opens at it before its page loads.
const measuredContentHeights = new Map<string, number>();

function rememberContentHeight(attachmentId: string, height: number) {
  measuredContentHeights.delete(attachmentId);
  measuredContentHeights.set(attachmentId, height);
  if (measuredContentHeights.size > MAX_MEASURED_CONTENT_HEIGHTS) {
    const oldest = measuredContentHeights.keys().next().value;
    if (oldest !== undefined) measuredContentHeights.delete(oldest);
  }
}

// A custom surface can be translucent. Flatten only those layers, leaving opaque
// CSS colors in their original color space for the chart's fills and strokes.
function paintedBackground(element: Element): string {
  const color = getComputedStyle(element).backgroundColor;
  const surface = parseThemeColor(color);
  if (!surface || surface.alpha === 1) return color;
  const layers = [surface];
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const background = parseThemeColor(getComputedStyle(parent).backgroundColor);
    if (!background || background.alpha === 0) continue;
    layers.push(background);
    if (background.alpha === 1) break;
  }
  return themeRgbToHexColor(
    layers.reduceRight(
      (base, layer) => mixThemeRgbColors(base, themeOklchToRgb(layer.color, false), layer.alpha),
      THEME_BLACK_FOREGROUND,
    ),
  );
}

// Ask the asset server for the Escape bridge on the initial load: expanding a
// bubble never navigates its iframe. Local blob/data URLs already carry their HTML.
function withEscapeBridge(src: string) {
  const url = new URL(src, window.location.href);
  if (url.protocol === "blob:" || url.protocol === "data:") return src;
  url.searchParams.set(HTML_RENDER_FULLSCREEN_PARAM, "");
  return url.href;
}

export function HtmlRenderFrame(props: {
  readonly environmentId: EnvironmentId;
  readonly inBubble: boolean;
  readonly htmlRender: HtmlRenderReference;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly onFullscreenChange?: (fullscreen: boolean) => void;
}) {
  const gt = useGT();
  const { attachmentId, title } = props.htmlRender;
  const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
  const [bubbleBackground, setBubbleBackground] = useState<string>();
  const observeBox = (box: HTMLDivElement) => {
    setWidth(box.clientWidth);
    const bubble = props.inBubble ? box.closest("[data-manager-html]") : null;
    const syncBackground = () => {
      if (bubble) setBubbleBackground(paintedBackground(bubble));
    };
    syncBackground();
    const observer = bubble ? new MutationObserver(syncBackground) : null;
    observer?.observe(box.ownerDocument.documentElement, { attributes: true });
    const stop = observeResize(box, ([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    return () => {
      observer?.disconnect();
      stop();
    };
  };
  // Client fonts can exceed the server-measured height and cause nested scrolling.
  const [contentHeight, setContentHeight] = useState(() =>
    measuredContentHeights.get(attachmentId),
  );
  const height = htmlRenderFrameHeight(props.htmlRender, width, contentHeight);
  const fileName = htmlRenderFileName(title);
  const resource = {
    _tag: "attachment" as const,
    attachmentId,
    fileName,
    mimeType: "text/html",
    disposition: "inline" as const,
  };
  // The frame keeps the first URL it loads, so later mints do not reload the page.
  const [loaded, setLoaded] = useState<{ src: string; expiresAt: number } | null>(null);
  const assetUrl = useLongLivedAssetUrl(loaded === null ? props.environmentId : null, resource);
  if (loaded === null && assetUrl._tag === "Success") {
    setLoaded({
      src: props.inBubble ? withEscapeBridge(assetUrl.url) : assetUrl.url,
      expiresAt: assetUrl.expiresAt,
    });
  }
  const src = loaded?.src ?? null;
  const failed = loaded === null && assetUrl._tag === "Failure";
  const refresh = useAssetUrlRefresh(props.environmentId, resource);
  const [expandedSrc, setExpandedSrc] = useState<string | null>(null);
  const { onFullscreenChange } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const portal = usePortalContainer();
  const [modal, setModal] = useState<HTMLDialogElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [modalHeight, setModalHeight] = useState<number>();
  const expanded = modal !== null || expandedSrc !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the parent's fullscreen pin while expanded and releases it on collapse or unmount
  useEffect(() => {
    if (!expanded) return;
    onFullscreenChange?.(true);
    return () => onFullscreenChange?.(false);
  }, [expanded, onFullscreenChange]);

  const documentFrame =
    src && (!props.inBubble || bubbleBackground) ? (
      <HtmlRenderDocument
        src={src}
        title={title}
        threadRef={props.threadRef}
        bubbleBackground={props.inBubble ? bubbleBackground : undefined}
        bubbleExpanded={modal !== null}
        onUnhandledEscape={modal ? () => modal.close() : undefined}
        className={props.inBubble && !modal ? "block size-full rounded-xl" : "block size-full"}
        containScroll
        onContentHeight={
          modal
            ? setModalHeight
            : (height) => {
                rememberContentHeight(attachmentId, height);
                setContentHeight(height);
              }
        }
        onFullscreenChange={modal ? undefined : onFullscreenChange}
      />
    ) : null;
  return (
    <div ref={observeBox} className="group/html-render relative" style={{ height }}>
      {src !== null ? (
        <>
          {props.inBubble ? (
            // Keep the same browsing context in the top layer, including form and chart state.
            <dialog
              ref={dialog}
              role={modal ? undefined : "presentation"}
              aria-label={modal ? gt`Expanded ${{ title }} preview` : undefined}
              className={
                modal
                  ? "fixed inset-0 m-auto w-[min(92vw,1176px)] max-w-none overflow-visible bg-transparent backdrop:bg-black/70"
                  : "contents"
              }
              onClose={() => {
                setModal(null);
                setZoom(1);
                setModalHeight(undefined);
              }}
              onClick={(event) => {
                if (event.target === event.currentTarget) dialog.current?.close();
              }}
            >
              <div
                className={
                  modal
                    ? "max-h-[min(86vh,calc(100vh-160px))] overflow-auto overscroll-contain rounded-lg bg-background p-4 shadow-2xl ring-1 ring-border/70"
                    : "contents"
                }
              >
                <div
                  style={modal ? { zoom, height: modalHeight ?? height } : undefined}
                  className={modal ? undefined : "contents"}
                >
                  <PortalContainerContext value={modal ?? portal}>
                    {documentFrame}
                  </PortalContainerContext>
                </div>
              </div>
              {modal && (
                <>
                  <Button
                    aria-label={gt`Close`}
                    size="icon-xs"
                    variant="media-close"
                    className="absolute right-0 -top-10"
                    onClick={() => dialog.current?.close()}
                  >
                    <XIcon />
                  </Button>
                  <HtmlRenderZoom title={title} zoom={zoom} setZoom={setZoom} />
                </>
              )}
            </dialog>
          ) : (
            documentFrame
          )}
          <div className="absolute end-2 top-2 flex gap-1 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/html-render:opacity-100 pointer-coarse:opacity-100">
            <SharedTooltipTrigger
              render={
                <Button
                  aria-label={gt`Open full screen`}
                  size="icon-xs"
                  variant="glass"
                  onClick={async () => {
                    if (dialog.current) {
                      dialog.current.showModal();
                      setModal(dialog.current);
                      dialog.current.querySelector("iframe")?.focus({ preventScroll: true });
                      return;
                    }
                    const url =
                      loaded !== null && loaded.expiresAt - Date.now() > MIN_URL_LIFE_MS
                        ? src
                        : await refresh().catch(() => null);
                    if (url !== null) {
                      setExpandedSrc(withEscapeBridge(url));
                    } else
                      toastManager.add({
                        type: "error",
                        title: gt`Page unavailable`,
                        description: gt`Reconnect to the environment and try again.`,
                      });
                  }}
                />
              }
              label={
                <>
                  <T>Open full screen</T>
                </>
              }
              side="left"
            >
              <Maximize2Icon className="size-3.5" />
            </SharedTooltipTrigger>
          </div>
          {expandedSrc !== null ? (
            <HtmlRenderDialog
              src={expandedSrc}
              htmlRender={props.htmlRender}
              threadRef={props.threadRef}
              onClose={() => setExpandedSrc(null)}
            />
          ) : null}
        </>
      ) : failed ? (
        <p className="flex size-full items-center justify-center text-muted-foreground text-xs">
          <T>
            Unable to load <Var>{title}</Var>
          </T>
        </p>
      ) : null}
    </div>
  );
}
