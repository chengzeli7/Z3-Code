import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  type ModelSelection,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  resolveContextualNewThreadProjectRef,
  resolveNewThreadModelSelectionOverride,
  startContextualNewThread,
} from "./chatThreadActions";

const PROJECT_DEFAULT_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "project-default",
};
const CARRIED_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "carried-model",
};

const LOCAL_ENV = EnvironmentId.make("local");
const REMOTE_ENV = EnvironmentId.make("remote");
const ZECODE_PROJECT = ProjectId.make("ze-code");
const IMAGE_OPT_PROJECT = ProjectId.make("image-opt");
const SCRATCH_PROJECT = ProjectId.make("scratch");
const ARCHIVED_PROJECT = ProjectId.make("archived");

const PROJECTS = [
  { environmentId: LOCAL_ENV, id: ZECODE_PROJECT, archivedAt: null },
  { environmentId: LOCAL_ENV, id: IMAGE_OPT_PROJECT, archivedAt: null },
  { environmentId: LOCAL_ENV, id: SCRATCH_PROJECT, archivedAt: null },
  { environmentId: LOCAL_ENV, id: ARCHIVED_PROJECT, archivedAt: "2026-01-01T00:00:00.000Z" },
  { environmentId: REMOTE_ENV, id: ZECODE_PROJECT, archivedAt: null },
] as const;

describe("chatThreadActions", () => {
  it("does not carry a non-explicit model from the destination draft back into itself", () => {
    expect(
      resolveNewThreadModelSelectionOverride({
        projectDefaultSelection: null,
        carrySelection: CARRIED_SELECTION,
        carrySourceDraftId: "draft-a",
        destinationDraftId: "draft-a",
      }),
    ).toBeNull();
  });

  it("keeps the project default above any carried selection", () => {
    expect(
      resolveNewThreadModelSelectionOverride({
        projectDefaultSelection: PROJECT_DEFAULT_SELECTION,
        carrySelection: CARRIED_SELECTION,
        carrySourceDraftId: "draft-a",
        destinationDraftId: "draft-b",
      }),
    ).toEqual(PROJECT_DEFAULT_SELECTION);
  });

  describe("resolveContextualNewThreadProjectRef", () => {
    const scopedImageOpt = {
      environmentId: LOCAL_ENV,
      id: IMAGE_OPT_PROJECT,
      memberProjectRefs: [{ environmentId: LOCAL_ENV, projectId: IMAGE_OPT_PROJECT }],
    };
    const scopedZeCode = {
      environmentId: LOCAL_ENV,
      id: ZECODE_PROJECT,
      memberProjectRefs: [{ environmentId: LOCAL_ENV, projectId: ZECODE_PROJECT }],
    };

    it("prefers the active thread's live project over the sidebar filter", () => {
      expect(
        resolveContextualNewThreadProjectRef({
          activeThread: { environmentId: LOCAL_ENV, projectId: ZECODE_PROJECT },
          activeDraftThread: null,
          projects: PROJECTS,
          scopedProjectGroups: [scopedImageOpt],
        }),
      ).toEqual({ environmentId: LOCAL_ENV, projectId: ZECODE_PROJECT });
    });

    it("uses the active draft thread's project including a scratch draft", () => {
      expect(
        resolveContextualNewThreadProjectRef({
          activeThread: undefined,
          activeDraftThread: { environmentId: LOCAL_ENV, projectId: SCRATCH_PROJECT },
          projects: PROJECTS,
          scopedProjectGroups: [],
        }),
      ).toEqual({ environmentId: LOCAL_ENV, projectId: SCRATCH_PROJECT });
    });

    it("falls back to the single scoped sidebar project when no thread is open", () => {
      expect(
        resolveContextualNewThreadProjectRef({
          activeThread: undefined,
          activeDraftThread: null,
          projects: PROJECTS,
          scopedProjectGroups: [scopedImageOpt],
        }),
      ).toEqual({ environmentId: LOCAL_ENV, projectId: IMAGE_OPT_PROJECT });
    });

    it("ignores an archived active thread project and falls back to scope or null", () => {
      expect(
        resolveContextualNewThreadProjectRef({
          activeThread: { environmentId: LOCAL_ENV, projectId: ARCHIVED_PROJECT },
          activeDraftThread: null,
          projects: PROJECTS,
          scopedProjectGroups: [scopedImageOpt],
        }),
      ).toEqual({ environmentId: LOCAL_ENV, projectId: IMAGE_OPT_PROJECT });

      expect(
        resolveContextualNewThreadProjectRef({
          activeThread: { environmentId: LOCAL_ENV, projectId: ARCHIVED_PROJECT },
          activeDraftThread: null,
          projects: PROJECTS,
          scopedProjectGroups: [],
        }),
      ).toBeNull();
    });

    it("returns null when no thread is open and sidebar scope is all or multi-project", () => {
      expect(
        resolveContextualNewThreadProjectRef({
          activeThread: undefined,
          activeDraftThread: null,
          projects: PROJECTS,
          scopedProjectGroups: [],
        }),
      ).toBeNull();

      expect(
        resolveContextualNewThreadProjectRef({
          activeThread: undefined,
          activeDraftThread: null,
          projects: PROJECTS,
          scopedProjectGroups: [scopedZeCode, scopedImageOpt],
        }),
      ).toBeNull();
    });
  });

  describe("startContextualNewThread", () => {
    it("opens a new thread in the resolved project directly", async () => {
      const handleNewThread = vi.fn().mockResolvedValue(null);
      const startScratchThread = vi.fn().mockResolvedValue(undefined);

      const started = await startContextualNewThread({
        activeThread: { environmentId: REMOTE_ENV, projectId: ZECODE_PROJECT },
        activeDraftThread: null,
        projects: PROJECTS,
        scopedProjectGroups: [],
        handleNewThread,
        resolveScratchEnvironmentId: () => LOCAL_ENV,
        startScratchThread,
      });

      expect(started).toBe(true);
      expect(handleNewThread).toHaveBeenCalledExactlyOnceWith({
        environmentId: REMOTE_ENV,
        projectId: ZECODE_PROJECT,
      });
      expect(startScratchThread).not.toHaveBeenCalled();
    });

    it("starts without a project when no thread or single project filter is active", async () => {
      const handleNewThread = vi.fn().mockResolvedValue(null);
      const startScratchThread = vi.fn().mockResolvedValue(undefined);
      const resolveScratchEnvironmentId = vi.fn().mockReturnValue(LOCAL_ENV);

      const started = await startContextualNewThread({
        activeThread: undefined,
        activeDraftThread: null,
        projects: PROJECTS,
        scopedProjectGroups: [],
        preferredEnvironmentId: REMOTE_ENV,
        handleNewThread,
        resolveScratchEnvironmentId,
        startScratchThread,
      });

      expect(started).toBe(true);
      expect(resolveScratchEnvironmentId).toHaveBeenCalledExactlyOnceWith(REMOTE_ENV);
      expect(startScratchThread).toHaveBeenCalledExactlyOnceWith(LOCAL_ENV);
      expect(handleNewThread).not.toHaveBeenCalled();
    });

    it("returns false when neither a project nor scratch environment is available", async () => {
      const handleNewThread = vi.fn().mockResolvedValue(null);
      const startScratchThread = vi.fn().mockResolvedValue(undefined);

      const started = await startContextualNewThread({
        activeThread: undefined,
        activeDraftThread: null,
        projects: PROJECTS,
        scopedProjectGroups: [],
        handleNewThread,
        resolveScratchEnvironmentId: () => null,
        startScratchThread,
      });

      expect(started).toBe(false);
      expect(handleNewThread).not.toHaveBeenCalled();
      expect(startScratchThread).not.toHaveBeenCalled();
    });
  });
});
