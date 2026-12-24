import { describe, expect, it } from "vitest";
import { teamSlugFromPath } from "@/lib/teams/use-team-members";

describe("teamSlugFromPath", () => {
  it("reads the Team slug from API and UI paths", () => {
    expect(teamSlugFromPath("groups/research/Plan.md")).toBe("research");
    expect(teamSlugFromPath("/Groups/research%20lab/x")).toBe("research lab");
    expect(teamSlugFromPath("personal/Plan.md")).toBeNull();
  });

  it("reads a malformed escape from a URL as no Team instead of throwing", () => {
    expect(teamSlugFromPath("groups/%zz/Plan.md")).toBeNull();
  });
});
