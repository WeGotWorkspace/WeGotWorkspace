import { describe, expect, it } from "vitest";
import { stripMarkdown } from "@/lib/models/strip-markdown";

describe("stripMarkdown HTML", () => {
  it("leaves no tag behind when tags are nested inside tags", () => {
    for (const input of ["a <<script>script>alert(1)<</script>/script> b", "<<b>b>x<</b>/b>"]) {
      expect(stripMarkdown(input)).not.toMatch(/<\/?[a-z]/i);
    }
  });

  it("keeps a spaced comparison", () => {
    expect(stripMarkdown("1 < 2 and <b>bold</b>")).toBe("1 < 2 and bold");
  });
});
