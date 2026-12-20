import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { draftModelDeadlines, resolveDraftModel } from "./draftModelRouting";
const now = Date.parse("2026-09-03T12:00:00Z");
const choice = (id: string) => ({ instanceId: ProviderInstanceId.make(id), model: "test-model" });
const primary = choice("codex");
const first = choice("first");
const last = choice("last");
function provider(model: typeof primary, minutes: number): ServerProvider {
  const checkedAt = new Date(now).toISOString();
  return {
    ...model,
    instanceId: model.instanceId,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [
        {
          id: "session",
          kind: "session",
          label: "Session",
          usedPercent: minutes ? 100 : 0,
          windowDurationMins: 300,
          resetsAt: new Date(now + minutes * 60000).toISOString(),
        },
      ],
    },
  };
}
const input = {
  settings: {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: Object.fromEntries(
      [primary, first, last].map(({ instanceId }) => [
        instanceId,
        { driver: ProviderDriverKind.make("codex"), enabled: true, config: {} },
      ]),
    ),
    fallbackModelSelections: [first, last],
    fallbackOnExplicitSelection: false,
  },
  defaultSelection: primary,
  selected: null,
  explicit: false,
  restored: false,
  providers: [provider(primary, 10), provider(first, 4), provider(last, 0)],
};
describe("draft model routing", () => {
  it("reschedules every exhausted provider in fallback order and reevaluates at reset", () => {
    expect(draftModelDeadlines(input)).toEqual([now + 600000, now + 240000]);
    expect(resolveDraftModel(input, now).selection).toEqual(last);
    expect(resolveDraftModel(input, now + 240001).selection).toEqual(first);
    expect(resolveDraftModel(input, now + 600001).selection).toEqual(primary);
  });
  it("protects an explicit choice and never re-routes a restored draft", () => {
    const manual = { ...input, explicit: true, selected: first };
    expect(resolveDraftModel(manual, now).selection).toEqual(first);
    const enabled = {
      ...manual,
      settings: { ...manual.settings, fallbackOnExplicitSelection: true },
    };
    expect(resolveDraftModel(enabled, now).selection).toEqual(last);
    expect(resolveDraftModel({ ...enabled, restored: true }, now).selection).toEqual(first);
    expect(draftModelDeadlines({ ...enabled, restored: true })).toEqual([]);
  });
  it("honors an empty chain even when an old single fallback remains", () => {
    const empty = {
      ...input,
      settings: { ...input.settings, fallbackModelSelections: [], fallbackModelSelection: last },
    };
    expect(resolveDraftModel(empty, now).selection).toEqual(primary);
    expect(draftModelDeadlines(empty)).toEqual([]);
  });
});
