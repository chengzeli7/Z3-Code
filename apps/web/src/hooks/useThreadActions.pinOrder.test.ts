import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { sortPinnedThreadsByOrderKey } from "@t3tools/client-runtime/state/thread-sort";
import { pinOrderKeyBetween } from "@t3tools/shared/pinOrderKey";
import { describe, expect, it } from "vite-plus/test";

import { resolveClientPinOrderKey, type PinOrderShellLike } from "./useThreadActions";

const envId = EnvironmentId.make("local");
const dotProjectId = ProjectId.make("proj-z3-dot");
const appProjectId = ProjectId.make("proj-app");

const projects = new Map<string, { title: string; workspaceRoot: string }>([
  [`${envId}:${dotProjectId}`, { title: "Z3 Dot", workspaceRoot: "/Users/test/.z3-code-dot" }],
  [`${envId}:${appProjectId}`, { title: "App", workspaceRoot: "/Users/test/app" }],
]);

const getProject = (environmentId: EnvironmentId, projectId: string) =>
  projects.get(`${environmentId}:${projectId}`) ?? null;

function makeShell(
  overrides: Partial<PinOrderShellLike> & Pick<PinOrderShellLike, "id" | "title">,
): PinOrderShellLike {
  return {
    environmentId: envId,
    projectId: appProjectId,
    pinnedAt: null,
    pinOrderKey: null,
    archivedAt: null,
    updatedAt: "2026-12-10T10:00:00.000Z",
    lineage: null,
    ...overrides,
  };
}

describe("resolveClientPinOrderKey", () => {
  it("pins a non-Guagua thread directly after Guagua when Guagua is the only pinned thread", () => {
    const guagua = makeShell({
      id: "guagua",
      projectId: dotProjectId,
      title: "呱呱",
      pinnedAt: "2026-12-10T09:00:00.000Z",
      pinOrderKey: "g",
    });
    const target = makeShell({ id: "thread-a", title: "Feature A" });

    const key = resolveClientPinOrderKey({
      target: { environmentId: envId, threadId: ThreadId.make("thread-a") },
      targetShell: target,
      shells: [guagua, target],
      getProject,
    });

    expect(key).toBe(pinOrderKeyBetween("g", null));
    const sorted = sortPinnedThreadsByOrderKey([
      { id: guagua.id, createdAt: guagua.updatedAt, pinOrderKey: guagua.pinOrderKey },
      { id: target.id, createdAt: target.updatedAt, pinOrderKey: key },
    ]);
    expect(sorted.map((row) => row.id)).toEqual(["guagua", "thread-a"]);
  });

  it("inserts a newly pinned thread between Guagua and existing #2/#3 pinned threads", () => {
    const guagua = makeShell({
      id: "guagua",
      projectId: dotProjectId,
      title: "呱呱",
      pinnedAt: "2026-12-10T09:00:00.000Z",
      pinOrderKey: "g",
    });
    const second = makeShell({
      id: "thread-2",
      title: "Second",
      pinnedAt: "2026-12-10T09:05:00.000Z",
      pinOrderKey: "m",
    });
    const third = makeShell({
      id: "thread-3",
      title: "Third",
      pinnedAt: "2026-12-10T09:10:00.000Z",
      pinOrderKey: "t",
    });
    const incoming = makeShell({ id: "thread-new", title: "Incoming" });

    const key = resolveClientPinOrderKey({
      target: { environmentId: envId, threadId: ThreadId.make("thread-new") },
      targetShell: incoming,
      shells: [guagua, second, third, incoming],
      getProject,
    });

    expect(key).toBe(pinOrderKeyBetween("g", "m"));
    const sorted = sortPinnedThreadsByOrderKey([
      { id: guagua.id, createdAt: guagua.updatedAt, pinOrderKey: guagua.pinOrderKey },
      { id: second.id, createdAt: second.updatedAt, pinOrderKey: second.pinOrderKey },
      { id: third.id, createdAt: third.updatedAt, pinOrderKey: third.pinOrderKey },
      { id: incoming.id, createdAt: incoming.updatedAt, pinOrderKey: key },
    ]);
    expect(sorted.map((row) => row.id)).toEqual(["guagua", "thread-new", "thread-2", "thread-3"]);
  });

  it("places Guagua strictly before all other pinned threads when re-pinned", () => {
    const guagua = makeShell({
      id: "guagua",
      projectId: dotProjectId,
      title: "呱呱",
      pinnedAt: null,
      pinOrderKey: null,
    });
    const existing = makeShell({
      id: "thread-1",
      title: "Existing",
      pinnedAt: "2026-12-10T09:05:00.000Z",
      pinOrderKey: "g",
    });

    const key = resolveClientPinOrderKey({
      target: { environmentId: envId, threadId: ThreadId.make("guagua") },
      targetShell: guagua,
      shells: [guagua, existing],
      getProject,
    });

    expect(key).toBe(pinOrderKeyBetween(null, "g"));
    expect(key! < "g").toBe(true);
  });

  it("behaves normally when Guagua is unpinned", () => {
    const guagua = makeShell({
      id: "guagua",
      projectId: dotProjectId,
      title: "呱呱",
      pinnedAt: null,
      pinOrderKey: null,
    });
    const existing = makeShell({
      id: "thread-1",
      title: "Existing",
      pinnedAt: "2026-12-10T09:05:00.000Z",
      pinOrderKey: "m",
    });
    const incoming = makeShell({ id: "thread-new", title: "Incoming" });

    const key = resolveClientPinOrderKey({
      target: { environmentId: envId, threadId: ThreadId.make("thread-new") },
      targetShell: incoming,
      shells: [guagua, existing, incoming],
      getProject,
    });

    expect(key).toBe(pinOrderKeyBetween(null, "m"));
  });

  it("keeps the Guagua manager thread locked via managerIdentity even after its real title is renamed", () => {
    const renamedManager = makeShell({
      id: "guagua-renamed",
      projectId: dotProjectId,
      title: "波比",
      pinnedAt: "2026-12-10T09:00:00.000Z",
      pinOrderKey: "g",
    });
    const incoming = makeShell({ id: "thread-new", title: "Incoming" });

    const key = resolveClientPinOrderKey({
      target: { environmentId: envId, threadId: ThreadId.make("thread-new") },
      targetShell: incoming,
      shells: [renamedManager, incoming],
      getProject,
      managerIdentity: {
        projectId: dotProjectId,
        threadId: "guagua-renamed",
      },
    });

    expect(key).toBe(pinOrderKeyBetween("g", null));
    const sorted = sortPinnedThreadsByOrderKey([
      {
        id: renamedManager.id,
        createdAt: renamedManager.updatedAt,
        pinOrderKey: renamedManager.pinOrderKey,
      },
      { id: incoming.id, createdAt: incoming.updatedAt, pinOrderKey: key },
    ]);
    expect(sorted.map((row) => row.id)).toEqual(["guagua-renamed", "thread-new"]);
  });
});
