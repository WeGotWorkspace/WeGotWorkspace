import { describe, expect, it } from "vitest";
import { assignMeetCallPages, clampMeetCallPage } from "@/meet-core/src/meet-call-pages";

const ids = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];

function pages(overrides: Partial<Parameters<typeof assignMeetCallPages>[0]> = {}) {
  return assignMeetCallPages({
    remoteIds: ids,
    perPage: 4,
    current: 0,
    previous: [],
    keep: [],
    lastHeard: {},
    ...overrides,
  });
}

describe("assignMeetCallPages", () => {
  it("fills pages in join order, at most perPage each", () => {
    expect(pages()).toEqual([["a", "b", "c", "d"], ["e", "f", "g", "h"], ["i"]]);
  });

  it("puts everyone on one page when they fit", () => {
    expect(pages({ perPage: 9 })).toEqual([ids]);
    expect(pages({ remoteIds: [] })).toEqual([]);
  });

  it("moves the speaker onto the current page, in place of the person heard least recently", () => {
    const result = pages({
      keep: ["g"],
      lastHeard: { a: 5, b: 1, c: 9, d: 7, g: 10 },
    });
    expect(result[0]).toEqual(["a", "g", "c", "d"]);
    // The person moved out takes the speaker's old place.
    expect(result[1]).toEqual(["e", "f", "b", "h"]);
  });

  it("prefers someone never heard, the last of them on a tie", () => {
    const result = pages({ keep: ["i"], lastHeard: { a: 3, b: 4 } });
    expect(result[0]).toEqual(["a", "b", "c", "i"]);
    expect(result[2]).toEqual(["d"]);
  });

  it("keeps the speaker and the pinned person on the page the user looks at", () => {
    const result = pages({ current: 1, keep: ["a", "i"], lastHeard: { e: 2, f: 3, g: 4, h: 1 } });
    expect(result[1]).toContain("a");
    expect(result[1]).toContain("i");
    expect(result.flat().sort()).toEqual([...ids].sort());
  });

  it("does not move a kept person who is already on the current page", () => {
    expect(pages({ keep: ["b"] })[0]).toEqual(["a", "b", "c", "d"]);
  });

  it("gives the pinned person the slot first when the page has room for one", () => {
    const result = pages({ perPage: 1, current: 0, keep: ["c", "e"] });
    expect(result[0]).toEqual(["c"]);
  });

  it("keeps the last order, so a swap holds once the speaker stops", () => {
    const first = pages({ keep: ["g"], lastHeard: { a: 5, b: 1, c: 9, d: 7 } });
    const next = pages({ previous: first, keep: [] });
    expect(next).toEqual(first);
  });

  it("drops people who left and adds newcomers at the end", () => {
    const previous = [["a", "b", "c", "d"], ["e", "f", "g", "h"], ["i"]];
    const result = pages({
      remoteIds: ["a", "c", "d", "e", "f", "g", "h", "i", "j"],
      previous,
    });
    expect(result).toEqual([["a", "c", "d", "e"], ["f", "g", "h", "i"], ["j"]]);
  });

  it("clamps a current page past the end to the last page", () => {
    const result = pages({ current: 7, keep: ["a"] });
    expect(result[2]).toEqual(["a"]);
    expect(clampMeetCallPage(7, 3)).toBe(2);
    expect(clampMeetCallPage(-1, 3)).toBe(0);
    expect(clampMeetCallPage(2, 0)).toBe(0);
  });
});
