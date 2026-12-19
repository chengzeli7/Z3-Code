import { getDocumentActivity, subscribeDocumentActivity } from "../../lib/documentActivity";

// A focus change or even a single missed intersection breaks the continuous dwell.
export function observeReadEnd(node: HTMLElement, onRead: () => void, bottomInset = 0) {
  const view = node.ownerDocument.defaultView;
  if (!view || !view.IntersectionObserver) return;
  let visible = false;
  let timer: number | undefined;
  let disposed = false;
  const eligible = () => {
    const activity = getDocumentActivity(view);
    return !disposed && visible && activity.visible && activity.focused && node.isConnected;
  };
  const reset = () => {
    view.clearTimeout(timer);
    if (!eligible()) return;
    timer = view.setTimeout(() => {
      if (observer.takeRecords().length) {
        observer.unobserve(node);
        observer.observe(node);
        visible = false;
        return;
      }
      if (eligible()) onRead();
    }, 800);
  };
  const observer = new view.IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        visible = entry.isIntersecting && entry.intersectionRatio >= 1;
        reset();
      }
    },
    {
      threshold: 1,
      // The composer overlays the scroll viewport rather than resizing it.
      root: bottomInset > 0 ? node.closest(".messages-timeline-scroll") : null,
      rootMargin: `0px 0px -${Math.max(0, bottomInset)}px 0px`,
    },
  );
  const stop = subscribeDocumentActivity(reset, view);
  observer.observe(node);
  return () => {
    disposed = true;
    observer.disconnect();
    stop();
    view.clearTimeout(timer);
  };
}
