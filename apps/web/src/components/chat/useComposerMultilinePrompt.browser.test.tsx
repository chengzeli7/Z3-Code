import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { useComposerMultilinePrompt } from "./useComposerMultilinePrompt";

function Prompt({ mobile }: { mobile: boolean }) {
  const [wrapped, observe] = useComposerMultilinePrompt(mobile);
  return (
    <div ref={observe} data-wrapped={String(wrapped)} style={{ width: 100 }}>
      <div data-testid="composer-editor" style={{ lineHeight: "20px" }}>
        A prompt with several words that must wrap
      </div>
    </div>
  );
}

it("observes wrapping only on mobile and releases the observer when switching to desktop", async () => {
  using observe = vi.spyOn(MutationObserver.prototype, "observe");
  using disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
  await using screen = await render(<Prompt mobile={false} />);
  const body = screen.container.querySelector("[data-wrapped]")!;
  const observerIndex = () => observe.mock.calls.findIndex(([target]) => target === body);
  expect(observerIndex()).toBe(-1);
  await screen.rerender(<Prompt mobile />);
  await vi.waitFor(() => expect(body.getAttribute("data-wrapped")).toBe("true"));
  expect(observerIndex()).toBeGreaterThanOrEqual(0);
  const observer = observe.mock.contexts[observerIndex()];
  await screen.rerender(<Prompt mobile={false} />);
  expect(disconnect.mock.contexts).toContain(observer);
  expect(body.getAttribute("data-wrapped")).toBe("false");
});
