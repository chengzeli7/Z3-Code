import { MessageId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  BACKGROUND_RELAY_STORAGE_KEY,
  markBackgroundRelayHandled,
  removeBackgroundRelayThreadState,
  restoreBackgroundRelayHandled,
  useBackgroundRelayStore,
} from "./backgroundRelayStore";

describe("backgroundRelayStore", () => {
  beforeEach(() => {
    useBackgroundRelayStore.setState({ handledByThreadKey: {} });
  });

  it("marks, updates, restores, and removes per-thread handled entries", () => {
    const m1 = MessageId.make("msg-1");
    const m2 = MessageId.make("msg-2");

    markBackgroundRelayHandled("env:thread-a", [m1, m2], "cleared-read");
    expect(useBackgroundRelayStore.getState().handledByThreadKey["env:thread-a"]).toEqual([
      { id: m1, reason: "cleared-read" },
      { id: m2, reason: "cleared-read" },
    ]);

    // Updating the reason moves the entry to the newest slot without duplicating it.
    markBackgroundRelayHandled("env:thread-a", [m1], "dismissed");
    expect(useBackgroundRelayStore.getState().handledByThreadKey["env:thread-a"]).toEqual([
      { id: m2, reason: "cleared-read" },
      { id: m1, reason: "dismissed" },
    ]);

    restoreBackgroundRelayHandled("env:thread-a", m1);
    expect(useBackgroundRelayStore.getState().handledByThreadKey["env:thread-a"]).toEqual([
      { id: m2, reason: "cleared-read" },
    ]);

    restoreBackgroundRelayHandled("env:thread-a", m2);
    expect(useBackgroundRelayStore.getState().handledByThreadKey["env:thread-a"]).toBeUndefined();

    markBackgroundRelayHandled("env:thread-b", [m1], "feishu-sent");
    removeBackgroundRelayThreadState("env:thread-b");
    expect(useBackgroundRelayStore.getState().handledByThreadKey["env:thread-b"]).toBeUndefined();
  });

  it("bounds persisted entries per thread and thread count", () => {
    const manyIds = Array.from({ length: 220 }, (_, index) => MessageId.make(`m-${index}`));
    markBackgroundRelayHandled("env:busy", manyIds, "dismissed");
    const stored = useBackgroundRelayStore.getState().handledByThreadKey["env:busy"] ?? [];
    expect(stored).toHaveLength(200);
    expect(stored[0]?.id).toBe(MessageId.make("m-20"));
    expect(stored[199]?.id).toBe(MessageId.make("m-219"));

    for (let index = 0; index < 55; index += 1) {
      markBackgroundRelayHandled(`env:t-${index}`, [MessageId.make(`x-${index}`)], "dismissed");
    }
    const keys = Object.keys(useBackgroundRelayStore.getState().handledByThreadKey);
    expect(keys).toHaveLength(50);
    expect(keys).not.toContain("env:busy");
    expect(keys).toContain("env:t-54");
  });

  it("sanitizes persisted payloads on merge", () => {
    const merge = useBackgroundRelayStore.persist.getOptions().merge;
    expect(merge).toBeDefined();
    expect(useBackgroundRelayStore.persist.getOptions().name).toBe(BACKGROUND_RELAY_STORAGE_KEY);

    const merged = merge!(
      {
        handledByThreadKey: {
          "env:valid": [
            { id: "msg-1", reason: "dismissed" },
            { id: "msg-1", reason: "cleared-read" },
            { id: "", reason: "dismissed" },
            { id: "msg-bad", reason: "invalid-reason" },
          ],
          "": [{ id: "msg-2", reason: "dismissed" }],
          "env:empty": "not-an-array",
        },
      },
      useBackgroundRelayStore.getState(),
    );

    expect(merged.handledByThreadKey).toEqual({
      "env:valid": [{ id: MessageId.make("msg-1"), reason: "dismissed" }],
    });
  });
});
