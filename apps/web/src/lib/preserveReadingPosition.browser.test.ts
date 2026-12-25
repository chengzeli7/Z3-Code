import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { fakeTimers } from "../../test/render";
import { preserveReadingPosition } from "./preserveReadingPosition";

describe("preserveReadingPosition", () => {
  it("keeps the reader's line through a resize that lands before the first layout report", async () => {
    const scroller = document.createElement("div");
    scroller.style.cssText =
      "width: 600px; height: 300px; overflow-y: auto; font: 16px/20px serif;";
    // The marker fits one line at both widths, so whichever caret the probe picks shares its top.
    scroller.innerHTML = Array.from({ length: 30 }, (_, index) =>
      index === 15
        ? "<p>Marker line.</p>"
        : `<p>${"Filler words that wrap across several lines. ".repeat(8)}</p>`,
    ).join("");
    document.body.append(scroller);
    onTestFinished(() => scroller.remove());
    const markerText = [...scroller.querySelectorAll("p")][15]!.firstChild!;
    const markerTop = () => {
      const range = document.createRange();
      range.setStart(markerText, 0);
      range.collapse(true);
      return range.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    };

    const stop = preserveReadingPosition(scroller);
    onTestFinished(stop);
    scroller.scrollTop += markerTop() - 24;
    scroller.dispatchEvent(new Event("scroll"));
    const before = markerTop();
    scroller.style.width = "300px";

    await vi.waitFor(() => expect(Math.abs(markerTop() - before)).toBeLessThan(2));
  });
});

it("coalesces input and selection changes into one caret capture per frame", () => {
  using _timers = fakeTimers();
  const scroller = document.createElement("div");
  scroller.contentEditable = "true";
  scroller.style.cssText = "width: 300px; height: 100px; overflow: auto; line-height: 20px;";
  scroller.innerHTML = "<p>Editor line</p>".repeat(40);
  document.body.append(scroller);
  onTestFinished(() => scroller.remove());
  scroller.focus();
  document.getSelection()?.collapse(scroller.children[20]!.firstChild!, 2);
  scroller.scrollTop = (scroller.children[20] as HTMLElement).offsetTop - 40;
  const stop = preserveReadingPosition(scroller);
  onTestFinished(stop);
  scroller.dispatchEvent(new Event("scroll"));
  const reads = vi.spyOn(scroller, "getBoundingClientRect");
  for (let key = 0; key < 4; key++) {
    scroller.dispatchEvent(new Event("input"));
    document.dispatchEvent(new Event("selectionchange"));
  }
  expect(reads).not.toHaveBeenCalled();
  vi.advanceTimersToNextFrame();
  expect(reads).toHaveBeenCalledTimes(1);
  scroller.dispatchEvent(new Event("input"));
  stop();
  vi.advanceTimersToNextFrame();
  expect(reads).toHaveBeenCalledTimes(1);
});
