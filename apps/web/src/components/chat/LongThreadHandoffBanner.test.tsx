import { RunId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { longThreadHandoffBannerItem } from "./LongThreadHandoffBanner";

const baseCallbacks = () => ({
  summarizeDisabled: false,
  continueDisabled: false,
  onSummarize: vi.fn(),
  onContinueInNewThread: vi.fn(),
  onDismissOffer: vi.fn(),
  onDismissReady: vi.fn(),
});

describe("longThreadHandoffBannerItem", () => {
  it("returns null for none state", () => {
    const item = longThreadHandoffBannerItem({
      ...baseCallbacks(),
      state: { kind: "none", turnCount: 0 },
    });
    expect(item).toBeNull();
  });

  it("hides the automatic offer banner by default", () => {
    const item = longThreadHandoffBannerItem({
      ...baseCallbacks(),
      state: { kind: "offer", turnCount: 40, milestone: 40 },
    });
    expect(item).toBeNull();
  });

  it("renders the offer banner only when showOfferBanner is explicitly enabled", () => {
    const callbacks = baseCallbacks();
    const item = longThreadHandoffBannerItem({
      ...callbacks,
      showOfferBanner: true,
      state: { kind: "offer", turnCount: 40, milestone: 40 },
    });
    expect(item).not.toBeNull();
    expect(item?.id).toBe("long-thread-handoff");
    expect(item?.title).toBe("This thread has reached 40 turns");
    item?.onDismiss?.();
    expect(callbacks.onDismissOffer).toHaveBeenCalledWith(40);
  });

  it("keeps showing the summarizing banner after manual trigger", () => {
    const item = longThreadHandoffBannerItem({
      ...baseCallbacks(),
      state: { kind: "summarizing", turnCount: 41, runId: RunId.make("run-sum-1") },
    });
    expect(item).not.toBeNull();
    expect(item?.id).toBe("long-thread-handoff");
    expect(item?.title).toBe("Summarizing thread for handoff…");
  });

  it("keeps showing the ready banner and wires dismiss callback", () => {
    const callbacks = baseCallbacks();
    const runId = RunId.make("run-ready-1");
    const item = longThreadHandoffBannerItem({
      ...callbacks,
      state: {
        kind: "ready",
        turnCount: 41,
        runId,
        assistantItemId: "assistant-item-1",
      },
    });
    expect(item).not.toBeNull();
    expect(item?.id).toBe("long-thread-handoff");
    expect(item?.title).toBe("Handoff summary is ready");
    item?.onDismiss?.();
    expect(callbacks.onDismissReady).toHaveBeenCalledWith(runId);
  });
});
