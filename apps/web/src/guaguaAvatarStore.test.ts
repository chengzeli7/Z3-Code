import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_GUAGUA_AVATAR_PRESET,
  GUAGUA_AVATAR_PRESETS,
  isGuaguaAvatarPreset,
  resolveGuaguaAvatarSrc,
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
    });
  });

  it("defaults to dachshund preset and exposes 7 built-in animated pet presets", () => {
    expect(GUAGUA_AVATAR_PRESETS.map((entry) => entry.id)).toEqual([
      "dachshund",
      "samoyed",
      "ragdoll",
      "shiba",
      "silver-cat",
      "arctic-fox",
      "border-collie",
    ]);
    const state = useGuaguaAvatarStore.getState();
    expect(state.preset).toBe("dachshund");
    expect(state.customImage).toBeNull();
    expect(resolveGuaguaAvatarSrc(state)).toContain("dachshund");
  });

  it("falls back safely when legacy storage contains the removed corgi preset", async () => {
    expect(isGuaguaAvatarPreset("corgi")).toBe(false);
    expect(isGuaguaAvatarPreset("silver-cat")).toBe(true);
    expect(isGuaguaAvatarPreset("arctic-fox")).toBe(true);

    const storage = useGuaguaAvatarStore.persist.getOptions().storage!;
    await storage.setItem("t3code:guagua-avatar:v1", {
      state: { preset: "corgi" as never, customImage: null },
      version: 1,
    });
    await useGuaguaAvatarStore.persist.rehydrate();
    const state = useGuaguaAvatarStore.getState();
    expect(state.preset).toBe(DEFAULT_GUAGUA_AVATAR_PRESET);
    expect(state.customImage).toBeNull();
    expect(resolveGuaguaAvatarSrc(state)).toContain("dachshund");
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
    useGuaguaAvatarStore.setState({ preset: "samoyed", customImage: null });
    await storage.setItem("t3code:guagua-avatar:v1", persistedSnapshot!);
    await useGuaguaAvatarStore.persist.rehydrate();
    expect(useGuaguaAvatarStore.getState().customImage).toBe(VALID_PNG_DATA_URL);
  });

  it("switches back from custom image to any preset and rejects invalid data URLs", () => {
    useGuaguaAvatarStore.getState().setCustomImage(VALID_PNG_DATA_URL);
    useGuaguaAvatarStore.getState().setCustomImage("javascript:alert(1)");
    expect(useGuaguaAvatarStore.getState().customImage).toBe(VALID_PNG_DATA_URL);

    useGuaguaAvatarStore.getState().setPreset("border-collie");
    const state = useGuaguaAvatarStore.getState();
    expect(state.preset).toBe("border-collie");
    expect(state.customImage).toBeNull();
    expect(resolveGuaguaAvatarSrc(state)).toContain("border-collie");
  });
});
