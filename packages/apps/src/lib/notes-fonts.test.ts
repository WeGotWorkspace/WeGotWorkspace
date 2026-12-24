/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_DOCS_FONTS, readDocsFonts } from "@/lib/docs-fonts";
import {
  NOTES_FONTS_STORAGE_KEY,
  readNotesFonts,
  useNotesFonts,
  writeNotesFonts,
} from "@/lib/notes-fonts";

afterEach(() => window.localStorage.clear());

describe("notes fonts", () => {
  it("defaults to the Docs defaults", () => {
    expect(readNotesFonts()).toEqual(DEFAULT_DOCS_FONTS);
  });

  it("stores its own choice, apart from Docs", () => {
    writeNotesFonts({ headings: "we-got-serif", body: "we-got-sans", bodyLineHeight: "relaxed" });
    expect(readNotesFonts()).toEqual({
      headings: "we-got-serif",
      body: "we-got-sans",
      bodyLineHeight: "relaxed",
    });
    expect(readDocsFonts()).toEqual(DEFAULT_DOCS_FONTS);
    expect(window.localStorage.getItem(NOTES_FONTS_STORAGE_KEY)).toContain("we-got-serif");
  });

  it("ignores invalid stored parts", () => {
    window.localStorage.setItem(
      NOTES_FONTS_STORAGE_KEY,
      '{"headings":"comic","bodyLineHeight":"compact"}',
    );
    expect(readNotesFonts()).toEqual({ ...DEFAULT_DOCS_FONTS, bodyLineHeight: "compact" });
  });

  it("the hook follows a change live", () => {
    const { result } = renderHook(() => useNotesFonts());
    expect(result.current.bodyLineHeight).toBe("comfortable");
    act(() => {
      writeNotesFonts({ ...DEFAULT_DOCS_FONTS, bodyLineHeight: "relaxed" });
    });
    expect(result.current.bodyLineHeight).toBe("relaxed");
  });
});
