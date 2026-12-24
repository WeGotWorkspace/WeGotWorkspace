import { describe, expect, it } from "vitest";
import { bulkTagSelection } from "./bulk-tag-selection";

describe("bulkTagSelection", () => {
  it("keeps the writable items, counts the skipped and unions their tags", () => {
    const items = [
      { id: "a", tags: ["x", "y"], ok: true },
      { id: "b", tags: ["y", "z"], ok: true },
      { id: "c", tags: ["only-readonly"], ok: false },
    ];
    const result = bulkTagSelection(items, (item) => item.ok);
    expect(result.writable.map((item) => item.id)).toEqual(["a", "b"]);
    expect(result.skipped).toBe(1);
    expect(result.tags).toEqual(["x", "y", "z"]);
  });
});
