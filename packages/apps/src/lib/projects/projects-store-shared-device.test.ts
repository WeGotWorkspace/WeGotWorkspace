// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { createMockProjectOperations } from "@/lib/api/mock/projects";
import { createProjectsStore, PROJECTS_CACHE_KEY } from "@/lib/projects/projects-store";

afterEach(() => localStorage.clear());

describe("Projects cache on a shared device", () => {
  it("is not written, so a refresh that ends after sign-out leaves nothing", async () => {
    localStorage.setItem(
      "wgw.device.storagePolicy",
      JSON.stringify({ version: 1, profile: "shared", modes: {}, budgets: {} }),
    );
    const store = createProjectsStore(createMockProjectOperations(), () => "alice");
    await store.load();
    expect(store.getSnapshot().projects.length).toBeGreaterThan(0);
    expect(localStorage.getItem(PROJECTS_CACHE_KEY)).toBeNull();
  });

  it("is written on an own device", async () => {
    localStorage.setItem(
      "wgw.device.storagePolicy",
      JSON.stringify({ version: 1, profile: "own", modes: {}, budgets: {} }),
    );
    const store = createProjectsStore(createMockProjectOperations(), () => "alice");
    await store.load();
    expect(localStorage.getItem(PROJECTS_CACHE_KEY)).not.toBeNull();
  });
});
