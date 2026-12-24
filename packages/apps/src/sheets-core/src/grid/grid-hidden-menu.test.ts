import { describe, expect, it } from "vitest";
import { openMenuEntries } from "./grid-hidden";

const cols = (hidden: boolean[]) => hidden.map((h, i) => ({ id: `c${i}`, hidden: h }));

describe("openMenuEntries (the chip menu stays open while items are shown)", () => {
  it("lists nothing when the menu is closed", () => {
    expect(openMenuEntries(cols([true, true]), null, ["c0", "c1"])).toEqual([]);
  });

  it("drops an item once it is shown and keeps file order", () => {
    const opened = ["c1", "c2", "c4"];
    expect(
      openMenuEntries(cols([false, true, true, false, true]), opened, []).map((x) => x.id),
    ).toEqual(["c1", "c2", "c4"]);
    expect(
      openMenuEntries(cols([false, false, true, false, true]), opened, []).map((x) => x.id),
    ).toEqual(["c2", "c4"]);
  });

  it("adds what a colleague hides next to the run while the menu is open", () => {
    const list = openMenuEntries(cols([false, true, true, true]), ["c1", "c2"], ["c1", "c2", "c3"]);
    expect(list.map((x) => x.id)).toEqual(["c1", "c2", "c3"]);
  });

  it("is empty once everything was shown", () => {
    expect(openMenuEntries(cols([false, false]), ["c0", "c1"], [])).toEqual([]);
  });
});
