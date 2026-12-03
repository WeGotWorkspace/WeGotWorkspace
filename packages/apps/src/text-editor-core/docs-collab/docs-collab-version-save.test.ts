import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  clearRestoredFrom,
  markRestoredFrom,
  pendingRestoredFrom,
} from "./docs-collab-version-save";

describe("the restore marker of a save", () => {
  it("clears only the restore it was told about", () => {
    const ydoc = new Y.Doc();
    markRestoredFrom(ydoc, "01JDVNEW000000000000000000");
    clearRestoredFrom(ydoc, "01JDVOLD000000000000000000");
    expect(pendingRestoredFrom(ydoc)).toBe("01JDVNEW000000000000000000");
    clearRestoredFrom(ydoc, "01JDVNEW000000000000000000");
    expect(pendingRestoredFrom(ydoc)).toBeNull();
  });
});
