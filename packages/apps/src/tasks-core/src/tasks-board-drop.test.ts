import { describe, expect, it } from "vitest";
import { dropPlacementAt } from "@/tasks-core/src/tasks-board-drop";

const cards = [
  { id: "a", top: 0, bottom: 40 },
  { id: "b", top: 50, bottom: 90 },
];

describe("dropPlacementAt", () => {
  it("drops before the first card whose middle is below the pointer", () => {
    expect(dropPlacementAt(cards, 10).placement).toEqual({ targetTaskId: "a", edge: "top" });
    expect(dropPlacementAt(cards, 45).placement).toEqual({ targetTaskId: "b", edge: "top" });
  });

  it("has no dead zone: the gap between cards maps to a slot, the line sits in it", () => {
    const result = dropPlacementAt(cards, 44);
    expect(result.placement).toEqual({ targetTaskId: "b", edge: "top" });
    expect(result.lineY).toBe(45);
  });

  it("drops last below the last card's middle, and in an empty column", () => {
    expect(dropPlacementAt(cards, 80)).toEqual({ placement: null, lineY: 95 });
    expect(dropPlacementAt([], 10)).toEqual({ placement: null, lineY: null });
  });
});
