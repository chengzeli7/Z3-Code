import { secondTick } from "@t3tools/client-runtime/clock";

/**
 * Ref callback that writes `format(Date.now())` into a node and, while `live`,
 * rewrites it on the shared second tick. Running timers update through the DOM
 * so a ticking label never re-renders the timeline or composer around it, and
 * pause ticking while the page is hidden in the background.
 */
export function tickTextContent(format: (nowMs: number) => string, live: boolean) {
  return (node: HTMLElement | null) => {
    if (!node) return;
    const write = () => {
      const text = format(Date.now());
      if (node.textContent !== text) node.textContent = text;
    };
    write();
    if (!live) return undefined;

    let unsubscribeTick: (() => void) | undefined;
    const syncSubscription = () => {
      const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
      if (hidden) {
        unsubscribeTick?.();
        unsubscribeTick = undefined;
        return;
      }
      write();
      unsubscribeTick ??= secondTick.subscribe(write);
    };
    syncSubscription();
    if (typeof document === "undefined") {
      return () => {
        unsubscribeTick?.();
      };
    }
    document.addEventListener("visibilitychange", syncSubscription);
    return () => {
      document.removeEventListener("visibilitychange", syncSubscription);
      unsubscribeTick?.();
    };
  };
}
