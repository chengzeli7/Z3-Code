import { HOST_CONTEXT_CHANGED_METHOD, KEY_DOWN_METHOD } from "./protocol.ts";

// The server appends this bridge even to charts saved with an older bootstrap.
// Keep the page's own dimensions intact when the same frame enters fullscreen.
function installBubbleStyles() {
  const sheet = document.createElement("style");
  sheet.textContent = `
    svg[viewBox]:not(svg svg) {
      max-width: 100% !important;
      height: auto !important;
    }
    html, body, body * {
      scrollbar-width: thin;
      scrollbar-color: color-mix(in srgb, var(--foreground) 28%, transparent) transparent;
    }
    /* Non-auto standard properties override Chromium's scrollbar pseudo-elements. */
    @supports selector(::-webkit-scrollbar) {
      html, body, body * {
        scrollbar-width: auto;
        scrollbar-color: auto;
      }
      html::-webkit-scrollbar, ::-webkit-scrollbar {
        display: block;
        width: 6px;
        height: 6px;
      }
      ::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }
      ::-webkit-scrollbar-thumb {
        background: color-mix(in srgb, var(--foreground) 28%, transparent);
        border-radius: 6px;
      }
    }
  `;
  document.head.append(sheet);
  sheet.disabled =
    getComputedStyle(document.documentElement).getPropertyValue("--t3-bubble").trim() !== "inline";
  window.addEventListener("message", ({ source, data }) => {
    if (source === window.parent && data?.method === HOST_CONTEXT_CHANGED_METHOD) {
      sheet.disabled = data.params?.styles?.variables?.["--t3-bubble"] !== "inline";
    }
  });
}

if (window.parent !== window) {
  installBubbleStyles();
  window.addEventListener(
    "keydown",
    (event) => {
      if (
        !event.isTrusted ||
        event.key !== "Escape" ||
        event.isComposing ||
        event.repeat ||
        document.fullscreenElement ||
        document.querySelector(":modal")
      )
        return;
      // Register during capture to run after the page's existing bubble listeners.
      const forward = (bubbled) => {
        if (bubbled !== event || event.defaultPrevented || event.cancelBubble) return;
        window.parent.postMessage(
          {
            jsonrpc: "2.0",
            method: KEY_DOWN_METHOD,
            params: { key: event.key, code: event.code },
          },
          "*",
        );
      };
      window.addEventListener("keydown", forward);
      setTimeout(() => window.removeEventListener("keydown", forward));
    },
    true,
  );
}
