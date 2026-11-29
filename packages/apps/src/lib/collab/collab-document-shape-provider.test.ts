import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { collabShapeIdForPath, loadCollabShapeForPath } from "@/lib/collab/collab-document-shape";

// The test setup imports `src/provide-collab-content-codec.ts`, as the app does.
describe("collab shapes by file", () => {
  it("names the spreadsheet shape for .ycsv and .csv, and none for a Doc", () => {
    expect(collabShapeIdForPath("/users/ann/Budget.ycsv")).toBe("ycsv");
    expect(collabShapeIdForPath("/groups/finance/Expenses.CSV")).toBe("ycsv");
    expect(collabShapeIdForPath("/users/ann/Plan.md")).toBeUndefined();
    expect(collabShapeIdForPath("/users/ann/notes")).toBeUndefined();
  });

  it("loads the shape where Sheets was never opened, and it reads the file text back", async () => {
    const shape = await loadCollabShapeForPath("/users/ann/Expenses.csv");
    expect(shape?.id).toBe("ycsv");
    const doc = new Y.Doc();
    shape!.seed(doc, "naam,bedrag\nAnn,5\n", { origin: "seed" });
    expect(shape!.isEmpty(doc)).toBe(false);
    expect(shape!.read(doc)).toBe("naam,bedrag\nAnn,5\n");
    expect(await loadCollabShapeForPath("/users/ann/Plan.md")).toBeNull();
  });
});
