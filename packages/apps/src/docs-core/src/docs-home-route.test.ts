import { describe, expect, it } from "vitest";
import { docsHomeSearchFromView, docsHomeViewFromSearch } from "@/docs-core/src/docs-home-route";

describe("docs home route", () => {
  it("keeps a tag view in the URL, as Drive does (?view=tag&path=…)", () => {
    expect(docsHomeSearchFromView({ type: "tag", tag: "client-a" })).toEqual({
      view: "tag",
      path: "client-a",
    });
    expect(docsHomeViewFromSearch({ view: "tag", path: "client-a" })).toEqual({
      type: "tag",
      tag: "client-a",
    });
  });

  it("reads a tag view that names no tag as All", () => {
    expect(docsHomeViewFromSearch({ view: "tag" })).toEqual({ type: "all" });
  });
});
