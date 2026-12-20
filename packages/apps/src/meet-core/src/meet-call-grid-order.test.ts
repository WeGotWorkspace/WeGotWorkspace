import { describe, expect, it } from "vitest";
import { orderMeetCallGrid } from "@/meet-core/src/meet-call-grid-order";

const ids = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];

function order(overrides: Partial<Parameters<typeof orderMeetCallGrid>[0]> = {}) {
  return orderMeetCallGrid({
    remoteIds: ids,
    firstScreen: 4,
    previous: [],
    keep: [],
    lastHeard: {},
    ...overrides,
  });
}

describe("orderMeetCallGrid", () => {
  it("keeps join order, everyone a place", () => {
    expect(order()).toEqual(ids);
    expect(order({ remoteIds: [] })).toEqual([]);
  });

  it("moves the speaker onto the first screen, in place of the person heard least recently", () => {
    const result = order({ keep: ["g"], lastHeard: { a: 5, b: 1, c: 9, d: 7, g: 10 } });
    expect(result.slice(0, 4)).toEqual(["a", "g", "c", "d"]);
    // The person moved out takes the speaker's old place.
    expect(result.slice(4)).toEqual(["e", "f", "b", "h", "i"]);
  });

  it("prefers someone never heard, the last of them on a tie", () => {
    const result = order({ keep: ["i"], lastHeard: { a: 3, b: 4 } });
    expect(result.slice(0, 4)).toEqual(["a", "b", "c", "i"]);
    expect(result.at(-1)).toBe("d");
  });

  it("does not move a kept person already on the first screen", () => {
    expect(order({ keep: ["b"] })).toEqual(ids);
  });

  it("gives the pinned person the place first when there is room for one", () => {
    expect(order({ firstScreen: 1, keep: ["c", "e"] })[0]).toBe("c");
  });

  it("keeps the last order, so a swap holds once the speaker stops", () => {
    const first = order({ keep: ["g"], lastHeard: { a: 5, b: 1, c: 9, d: 7 } });
    expect(order({ previous: first, keep: [] })).toEqual(first);
  });

  it("drops people who left and adds newcomers at the end", () => {
    expect(
      order({ remoteIds: ["a", "c", "d", "e", "f", "g", "h", "i", "j"], previous: ids }),
    ).toEqual(["a", "c", "d", "e", "f", "g", "h", "i", "j"]);
  });
});
