import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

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
import { reconcileGuaguaNameWithServer, saveGuaguaCustomName } from "./guaguaNameSync";

const VALID_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+XioAAAAASUVORK5CYII=";

describe("guaguaAvatarStore", () => {
  beforeEach(() => {
    useGuaguaAvatarStore.persist.clearStorage();
    useGuaguaAvatarStore.setState({
      preset: DEFAULT_GUAGUA_AVATAR_PRESET,
      customImage: null,
      customName: null,
      customNameSyncedWithServer: false,
    });
  });

  it("offers only five Kurisu expressions and follows chat status by default", () => {
    expect(GUAGUA_AVATAR_PRESETS.map((entry) => entry.id)).toEqual([
      "xiaomi-headphones",
      "xiaomi-coffee",
      "xiaomi-wink",
      "xiaomi-blush",
      "xiaomi-arms",
    ]);
    const state = useGuaguaAvatarStore.getInitialState();
    expect(state.preset).toBe("xiaomi-dynamic");
    expect(state.customImage).toBeNull();
    expect(state.customName).toBeNull();
    expect(resolveGuaguaAvatarSrc(state)).toContain("xiaomi-headphones.webp");
  });

  it.each([
    "claude56_01",
    "claude56_02",
    "claude56_03",
    "claude56_04",
    "claude56_05",
    "dachshund",
    "arctic-fox",
    "samoyed",
    "ragdoll",
    "musk",
    "altman",
    "jensen",
    "trump",
    "tibo",
    "corgi",
    "shiba",
    "silver-cat",
    "border-collie",
    "unknown",
  ])("falls back to dynamic expressions when restoring %s", async (removed) => {
    expect(isGuaguaAvatarPreset(removed)).toBe(false);
    expect(guaguaAvatarPresetMeta(removed).id).toBe("xiaomi-headphones");
    const storage = useGuaguaAvatarStore.persist.getOptions().storage!;
    await storage.setItem("t3code:guagua-avatar:v1", {
      state: { preset: removed as never, customImage: null, customName: "Marsk" },
      version: 1,
    });
    await useGuaguaAvatarStore.persist.rehydrate();
    const state = useGuaguaAvatarStore.getState();
    expect(state.preset).toBe("xiaomi-dynamic");
    expect(state.customName).toBe("Marsk");
    expect(state.customImage).toBeNull();
    expect(resolveGuaguaAvatarSrc(state)).toContain("xiaomi-headphones.webp");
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
    useGuaguaAvatarStore.setState({ preset: "xiaomi-wink", customImage: null, customName: null });
    await storage.setItem("t3code:guagua-avatar:v1", persistedSnapshot!);
    await useGuaguaAvatarStore.persist.rehydrate();
    expect(useGuaguaAvatarStore.getState().customImage).toBe(VALID_PNG_DATA_URL);
  });

  it("switches back from custom image to any preset and rejects invalid data URLs", () => {
    useGuaguaAvatarStore.getState().setCustomImage(VALID_PNG_DATA_URL);
    useGuaguaAvatarStore.getState().setCustomImage("javascript:alert(1)");
    expect(useGuaguaAvatarStore.getState().customImage).toBe(VALID_PNG_DATA_URL);

    useGuaguaAvatarStore.getState().setPreset("xiaomi-arms");
    const state = useGuaguaAvatarStore.getState();
    expect(state.preset).toBe("xiaomi-arms");
    expect(state.customImage).toBeNull();
    expect(resolveGuaguaAvatarSrc(state)).toContain("xiaomi-arms");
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

  it("migrates legacy localStorage customName up to server once, then follows server updates including clears", async () => {
    const envId = EnvironmentId.make("env-sync-test");
    const migrateToServer = vi.fn(async () => true);

    // Pre-existing localStorage customName before server sync.
    useGuaguaAvatarStore.setState({
      customName: "贾维斯",
      customNameSyncedWithServer: false,
    });

    reconcileGuaguaNameWithServer({
      environmentId: envId,
      generation: 1,
      serverName: null,
      serverConfigured: false,
      migrateToServer,
    });
    expect(migrateToServer).toHaveBeenCalledWith("贾维斯");
    await Promise.resolve();
    expect(useGuaguaAvatarStore.getState().customName).toBe("贾维斯");
    expect(useGuaguaAvatarStore.getState().customNameSyncedWithServer).toBe(true);

    // Server changes to a new name -> client mirrors immediately.
    reconcileGuaguaNameWithServer({
      environmentId: envId,
      generation: 1,
      serverName: "波比",
      serverConfigured: true,
      migrateToServer,
    });
    expect(useGuaguaAvatarStore.getState().customName).toBe("波比");

    // Server clears name back to null -> client clears without re-uploading old name.
    reconcileGuaguaNameWithServer({
      environmentId: envId,
      generation: 2,
      serverName: null,
      serverConfigured: true,
      migrateToServer,
    });
    expect(useGuaguaAvatarStore.getState().customName).toBeNull();
    expect(migrateToServer).toHaveBeenCalledTimes(1);

    // An unmigrated secondary browser with stale localStorage must NOT resurrect a cleared name.
    const envIdB = EnvironmentId.make("env-sync-test-b");
    const migrateDeviceB = vi.fn(async () => true);
    useGuaguaAvatarStore.setState({
      customName: "贾维斯",
      customNameSyncedWithServer: false,
    });
    reconcileGuaguaNameWithServer({
      environmentId: envIdB,
      generation: 1,
      serverName: null,
      serverConfigured: true,
      migrateToServer: migrateDeviceB,
    });
    expect(migrateDeviceB).not.toHaveBeenCalled();
    expect(useGuaguaAvatarStore.getState().customName).toBeNull();
    expect(useGuaguaAvatarStore.getState().customNameSyncedWithServer).toBe(true);
  });

  it("rolls back local state and avoids diverging thread.title when saving to server fails", async () => {
    const envId = EnvironmentId.make("env-save-fail");
    const threadId = ThreadId.make("mcp:launch:guagua-main");
    useGuaguaAvatarStore.setState({
      customName: "贾维斯",
      customNameSyncedWithServer: true,
    });
    const updateThreadTitle = vi.fn(async () => true);
    const notifyError = vi.fn();

    const saved = await saveGuaguaCustomName(
      {
        rawName: "波比",
        defaultTitle: "呱呱",
        environmentId: envId,
        threadId,
      },
      {
        hasConnectedServer: () => true,
        canWriteSettings: () => true,
        canOperateThreads: () => true,
        serverOwnsManagerTitle: () => false,
        persistToServer: async () => false,
        updateThreadTitle,
        notifyError,
      },
    );

    expect(saved).toBe("贾维斯");
    expect(useGuaguaAvatarStore.getState().customName).toBe("贾维斯");
    expect(useGuaguaAvatarStore.getState().customNameSyncedWithServer).toBe(true);
    expect(updateThreadTitle).not.toHaveBeenCalled();
    expect(notifyError).toHaveBeenCalledTimes(1);
  });
});
