import { DEFAULT_CLIENT_SETTINGS, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  isDefaultThreadDetailsSettings,
  RESET_THREAD_DETAILS_ITEMS,
  resolveThreadDetailsVisibility,
  setThreadDetailsItem,
  THREAD_DETAILS_ITEMS,
  toggleThreadDetailsUsageProvider,
} from "./threadDetailsItems";

const usage = THREAD_DETAILS_ITEMS.find((item) => item.id === "usage")!;
const servers = THREAD_DETAILS_ITEMS.find((item) => item.id === "servers")!;
const antigravity = ProviderInstanceId.make("antigravity");
const codex = ProviderInstanceId.make("codex");
const claude = ProviderInstanceId.make("claudeAgent");

describe("thread details items", () => {
  it.each([
    { legacy: false, items: {}, usage: false, context: false },
    { legacy: true, items: {}, usage: true, context: true },
    { legacy: true, items: { usage: false }, usage: false, context: true },
    { legacy: false, items: { usage: true, retired: false }, usage: true, context: false },
  ])("resolves Usage and Context from overrides and the retired Labs flag: %o", (row) => {
    const visibility = resolveThreadDetailsVisibility({
      threadDetailsItems: row.items,
      threadDetailsUsageEnabled: row.legacy,
    });
    expect(visibility.usage).toBe(row.usage);
    expect(visibility.context).toBe(row.context);
    expect(visibility.servers).toBe(true);
  });

  it("stores only choices that differ from the default", () => {
    const legacyOn = { threadDetailsItems: {}, threadDetailsUsageEnabled: true };
    expect(setThreadDetailsItem(legacyOn, usage, false)).toEqual({ usage: false });
    expect(setThreadDetailsItem(legacyOn, usage, true)).toEqual({});

    const hidden = { threadDetailsItems: { servers: false }, threadDetailsUsageEnabled: false };
    expect(setThreadDetailsItem(hidden, servers, true)).toEqual({});
  });

  it("toggles pinned usage providers and tracks default state", () => {
    expect(DEFAULT_CLIENT_SETTINGS.threadDetailsUsageProviders).toEqual([antigravity, codex]);
    expect(isDefaultThreadDetailsSettings(DEFAULT_CLIENT_SETTINGS)).toBe(true);

    const withClaude = toggleThreadDetailsUsageProvider([antigravity, codex], claude, true);
    expect(withClaude).toEqual([antigravity, codex, claude]);
    expect(toggleThreadDetailsUsageProvider(withClaude, claude, true)).toEqual(withClaude);
    expect(
      isDefaultThreadDetailsSettings({
        ...DEFAULT_CLIENT_SETTINGS,
        threadDetailsUsageProviders: withClaude,
      }),
    ).toBe(false);

    const withoutCodex = toggleThreadDetailsUsageProvider(withClaude, codex, false);
    expect(withoutCodex).toEqual([antigravity, claude]);

    expect(isDefaultThreadDetailsSettings(RESET_THREAD_DETAILS_ITEMS)).toBe(true);
  });
});
