// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  forgetAccountOrigin,
  rememberAccountOrigin,
  rememberProjectCollaborator,
} from "@/lib/api/wgw/external-account";
import type { ProjectOperations } from "@/lib/api/wgw/projects";
import { createProjectsStore, PROJECTS_CACHE_KEY } from "@/lib/projects/projects-store";

function operations(overrides: Partial<ProjectOperations> = {}) {
  const list = vi.fn<ProjectOperations["list"]>(async () => []);
  const listTeams = vi.fn<ProjectOperations["listTeams"]>(async () => ({
    username: "ada",
    teams: [],
  }));
  return {
    list,
    listTeams,
    ops: { list, listTeams, ...overrides } as unknown as ProjectOperations,
  };
}

describe("projects store: push state", () => {
  it("hands the pushed state to both reads", async () => {
    const { ops, list, listTeams } = operations();
    await createProjectsStore(ops, () => "ada").load("S1");
    expect(list).toHaveBeenCalledWith({ state: "S1" });
    expect(listTeams).toHaveBeenCalledWith({ state: "S1" });
  });

  it("joins a read under way for the same state", async () => {
    const { ops, list } = operations();
    const store = createProjectsStore(ops, () => "ada");
    await Promise.all([store.load("S1"), store.load("S1"), store.load()]);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("does not settle a newer state for a read under way: it reads again after it", async () => {
    const { ops, list } = operations();
    const store = createProjectsStore(ops, () => "ada");
    await Promise.all([store.load("S1"), store.load("S2")]);
    expect(list.mock.calls.map((call) => call[0])).toEqual([{ state: "S1" }, { state: "S2" }]);
  });
});

describe("projects store: offline copy of an external account", () => {
  beforeEach(() => {
    localStorage.clear();
    forgetAccountOrigin();
  });

  async function offlineAfterFailure(): Promise<string> {
    const { ops } = operations();
    await createProjectsStore(ops, () => "ada").load();
    const failing = operations({
      list: vi.fn(async () => {
        throw new TypeError("network down");
      }),
    });
    const store = createProjectsStore(failing.ops, () => "ada");
    await store.load();
    return store.getSnapshot().status;
  }

  it("caches a collaborator's list and serves it after a network failure", async () => {
    rememberAccountOrigin("guest");
    rememberProjectCollaborator(true);
    expect(await offlineAfterFailure()).toBe("offline");
    expect(localStorage.getItem(PROJECTS_CACHE_KEY)).not.toBeNull();
  });

  it("caches nothing for a guest without a Project", async () => {
    rememberAccountOrigin("guest");
    expect(await offlineAfterFailure()).toBe("error");
    expect(localStorage.getItem(PROJECTS_CACHE_KEY)).toBeNull();
  });
});
