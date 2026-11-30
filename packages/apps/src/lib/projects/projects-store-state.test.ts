import { describe, expect, it, vi } from "vitest";
import type { ProjectOperations } from "@/lib/api/wgw/projects";
import { createProjectsStore } from "@/lib/projects/projects-store";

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
