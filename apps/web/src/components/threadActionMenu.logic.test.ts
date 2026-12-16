import { describe, expect, it } from "vite-plus/test";

import type { ContextMenuItem } from "@t3tools/contracts";

import {
  buildSidebarThreadMenuItems,
  buildThreadActionMenuItems,
  threadActionRequiresOperate,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("disables archive, moving and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
      canContinueElsewhere: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "continue-elsewhere")?.disabled).toBe(true);
  });

  it("places Mute / Unmute notifications right below Snooze and allows read-only clients", () => {
    const unmutedItems = buildThreadActionMenuItems({
      ...baseState,
      canOperate: false,
      isMuted: false,
    });
    const snoozeIndex = unmutedItems.findIndex((item) => item.id === "snooze");
    const muteItem = unmutedItems[snoozeIndex + 1];
    expect(muteItem?.id).toBe("mute");
    expect(muteItem?.icon).toBe("bell-off");
    expect(muteItem?.disabled).not.toBe(true);
    expect(threadActionRequiresOperate("mute")).toBe(false);
    expect(threadActionRequiresOperate("unmute")).toBe(false);

    const mutedItems = buildThreadActionMenuItems({
      ...baseState,
      isMuted: true,
    });
    const unmuteItem = mutedItems[mutedItems.findIndex((item) => item.id === "snooze") + 1];
    expect(unmuteItem?.id).toBe("unmute");
    expect(unmuteItem?.icon).toBe("bell");
  });
});

describe("buildSidebarThreadMenuItems", () => {
  it("keeps guest sharing, copying and triage open to read-only clients", () => {
    const items = buildSidebarThreadMenuItems({
      ...baseState,
      canOperate: false,
      canTriage: true,
      grouped: false,
      branch: "main",
      canShareWithGuest: true,
      canContinueElsewhere: true,
      canMoveWorkspace: true,
      confirmsDelete: true,
    });
    const disabled = (list: ReadonlyArray<ContextMenuItem>): string[] =>
      list.flatMap((item) => [
        ...(item.disabled ? [item.id] : []),
        ...disabled(item.children ?? []),
      ]);
    expect(disabled(items)).toEqual([
      "pin",
      "rename",
      "regenerate-title",
      "organize",
      "group",
      "move-workspace",
      "continue-elsewhere",
      "archive",
      "delete",
    ]);
  });

  it("always keeps Mute / Unmute notifications visible for regular and scheduled threads", () => {
    const regularUnmuted = buildSidebarThreadMenuItems({
      ...baseState,
      isMuted: false,
      isScheduledTaskThread: false,
      confirmsDelete: true,
    });
    const snoozeIdx = regularUnmuted.findIndex((item) => item.id === "snooze");
    expect(regularUnmuted[snoozeIdx + 1]?.id).toBe("mute");
    expect(regularUnmuted[snoozeIdx + 1]?.disabled).not.toBe(true);

    const scheduledMuted = buildSidebarThreadMenuItems({
      ...baseState,
      isMuted: true,
      isScheduledTaskThread: true,
      canOperate: false,
      confirmsDelete: true,
    });
    const unmuteItem = scheduledMuted.find((item) => item.id === "unmute");
    expect(unmuteItem).toBeDefined();
    expect(unmuteItem?.disabled).not.toBe(true);
  });
});
