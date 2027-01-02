import { describe, expect, it } from "vitest";
import { textEditorRootAttributes } from "@/text-editor-core/src/text-editor-root-attributes";

describe("textEditorRootAttributes", () => {
  it("puts no Tailwind state variant on the root (each sets custom properties on the root)", () => {
    for (const editable of [true, false]) {
      const classes = textEditorRootAttributes({ editable }).class!.split(/\s+/);
      expect(classes).toContain("text-editor-prose");
      expect(classes.filter((name) => name.includes(":"))).toEqual([]);
    }
  });
});
