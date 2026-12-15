import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_GUAGUA_AVATAR_PRESET,
  GUAGUA_AVATAR_PRESETS,
  GUAGUA_CUSTOM_NAME_MAX_LENGTH,
  guaguaAvatarPresetMeta,
  isGuaguaAvatarPreset,
  normalizeGuaguaCustomName,
  resolveGuaguaAvatarSrc,
  resolveGuaguaDisplayName,
  resolveGuaguaThreadDisplayTitle,
  useGuaguaAvatarStore,
} from "./guaguaAvatarStore";

const VALID_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+XioAAAAASUVORK5CYII=";

describe("guaguaAvatarStore", () => {
  beforeEach(() => {
    useGuaguaAvatarStore.persist.clearStorage();
    useGuaguaAvatarStore.setState({
      preset: DEFAULT_GUAGUA_AVATAR_PRESET,
      customImage: null,
      customName: null,
    });
  });

  it("defaults to dachshund preset and exposes 9 built-in presets in exact order", () => {
    expect(GUAGUA_AVATAR_PRESETS.map((entry) => entry.id)).toEqual([
      "dachshund",
      "arctic-fox",
      "samoyed",
      "ragdoll",
      "musk",
      "altman",
      "jensen",
      "trump",
      "tibo",
    ]);
    const state = useGuaguaAvatarStore.getState();
    expect(state.preset).toBe("dachshund");
    expect(state.customImage).toBeNull();
    expect(state.customName).toBeNull();
    expect(resolveGuaguaAvatarSrc(state)).toContain("dachshund");
  });

  it("falls back safely when legacy storage contains removed presets", async () => {
    for (const removed of ["corgi", "shiba", "silver-cat", "border-collie"] as const) {
      expect(isGuaguaAvatarPreset(removed)).toBe(false);
      expect(guaguaAvatarPresetMeta(removed as never).id).toBe(DEFAULT_GUAGUA_AVATAR_PRESET);

      const storage = useGuaguaAvatarStore.persist.getOptions().storage!;
      await storage.setItem("t3code:guagua-avatar:v1", {
        state: { preset: removed as never, customImage: null, customName: null },
        version: 1,
      });
      await useGuaguaAvatarStore.persist.rehydrate();
      const state = useGuaguaAvatarStore.getState();
      expect(state.preset).toBe(DEFAULT_GUAGUA_AVATAR_PRESET);
      expect(state.customImage).toBeNull();
      expect(resolveGuaguaAvatarSrc(state)).toContain("dachshund");
    }
  });

  it("persists custom uploaded image and restores across rehydration", async () => {
    useGuaguaAvatarStore.getState().setCustomImage(VALID_PNG_DATA_URL);
    expect(useGuaguaAvatarStore.getState().customImage).toBe(VALID_PNG_DATA_URL);
    const resolved = resolveGuaguaAvatarSrc(useGuaguaAvatarStore.getState());
    expect(resolved.startsWith("blob:") || resolved === VALID_PNG_DATA_URL).toBe(true);
    // Repeated lookups reuse the same cached ObjectURL / src.
    expect(resolveGuaguaAvatarSrc(useGuaguaAvatarStore.getState())).toBe(resolved);

    // Capture persisted snapshot, mutate in-memory state, restore persisted snapshot, and rehydrate.
    const storage = useGuaguaAvatarStore.persist.getOptions().storage!;
    const persistedSnapshot = await storage.getItem("t3code:guagua-avatar:v1");
    expect(persistedSnapshot).not.toBeNull();
    useGuaguaAvatarStore.setState({ preset: "samoyed", customImage: null, customName: null });
    await storage.setItem("t3code:guagua-avatar:v1", persistedSnapshot!);
    await useGuaguaAvatarStore.persist.rehydrate();
    expect(useGuaguaAvatarStore.getState().customImage).toBe(VALID_PNG_DATA_URL);
  });

  it("switches back from custom image to any preset and rejects invalid data URLs", () => {
    useGuaguaAvatarStore.getState().setCustomImage(VALID_PNG_DATA_URL);
    useGuaguaAvatarStore.getState().setCustomImage("javascript:alert(1)");
    expect(useGuaguaAvatarStore.getState().customImage).toBe(VALID_PNG_DATA_URL);

    useGuaguaAvatarStore.getState().setPreset("jensen");
    const state = useGuaguaAvatarStore.getState();
    expect(state.preset).toBe("jensen");
    expect(state.customImage).toBeNull();
    expect(resolveGuaguaAvatarSrc(state)).toContain("jensen");
  });

  it("normalizes custom names (trim, control chars, newline, max length) and persists them", async () => {
    expect(normalizeGuaguaCustomName(null)).toBeNull();
    expect(normalizeGuaguaCustomName("   \t\r\n  ")).toBeNull();
    expect(normalizeGuaguaCustomName("\u0000\u001b\u007f")).toBeNull();
    expect(normalizeGuaguaCustomName("  小铁\r\n大管家\u0000  ")).toBe("小铁 大管家");
    expect(normalizeGuaguaCustomName("🚀".repeat(30))).toBe(
      "🚀".repeat(GUAGUA_CUSTOM_NAME_MAX_LENGTH),
    );
    expect(resolveGuaguaDisplayName(null)).toBe("Guagua");
    expect(resolveGuaguaDisplayName("  Jarvis  ")).toBe("Jarvis");

    useGuaguaAvatarStore.getState().setCustomName("  马总  ");
    expect(useGuaguaAvatarStore.getState().customName).toBe("马总");

    const storage = useGuaguaAvatarStore.persist.getOptions().storage!;
    const persistedSnapshot = await storage.getItem("t3code:guagua-avatar:v1");
    expect(persistedSnapshot).not.toBeNull();
    useGuaguaAvatarStore.setState({ customName: null });
    await storage.setItem("t3code:guagua-avatar:v1", persistedSnapshot!);
    await useGuaguaAvatarStore.persist.rehydrate();
    expect(useGuaguaAvatarStore.getState().customName).toBe("马总");

    // Empty / whitespace clears back to null (localized default).
    useGuaguaAvatarStore.getState().setCustomName("   ");
    expect(useGuaguaAvatarStore.getState().customName).toBeNull();
  });

  it("resolves display title only for the primary Guagua manager thread", () => {
    const z3DotProject = { id: "p-z3", title: "Z3 Dot", workspaceRoot: "/tmp/.z3-code-dot" };
    const managerThread = {
      id: "t-guagua",
      projectId: "p-z3",
      title: "呱呱",
      pinnedAt: "2026-12-10T00:00:00.000Z",
    };
    const normalThread = {
      id: "t-other",
      projectId: "p-z3",
      title: "普通排查线程",
      pinnedAt: null,
    };

    useGuaguaAvatarStore.getState().setCustomName("老黄");
    expect(resolveGuaguaThreadDisplayTitle({ project: z3DotProject, thread: managerThread })).toBe(
      "老黄",
    );
    expect(resolveGuaguaThreadDisplayTitle({ project: z3DotProject, thread: normalThread })).toBe(
      "普通排查线程",
    );
  });
});
