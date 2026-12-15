import { describe, expect, it } from "vitest";
import { findChord } from "./use-sheets-find-host";

const key = (
  code: string,
  mods: Partial<Record<"metaKey" | "ctrlKey" | "shiftKey" | "altKey", boolean>>,
) => ({
  code,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

describe("find chords (#2653)", () => {
  it("⌘F finds on a Mac, Ctrl+F elsewhere", () => {
    expect(findChord(key("KeyF", { metaKey: true }), true)).toBe("find");
    expect(findChord(key("KeyF", { ctrlKey: true }), true)).toBeNull();
    expect(findChord(key("KeyF", { ctrlKey: true }), false)).toBe("find");
  });
  it("replace is Ctrl+H, and ⌘⇧H on a Mac (⌘H hides the app)", () => {
    expect(findChord(key("KeyH", { ctrlKey: true }), false)).toBe("replace");
    expect(findChord(key("KeyH", { metaKey: true, shiftKey: true }), true)).toBe("replace");
    expect(findChord(key("KeyH", { metaKey: true }), true)).toBeNull();
    expect(findChord(key("KeyF", { ctrlKey: true, altKey: true }), false)).toBeNull();
  });
});
