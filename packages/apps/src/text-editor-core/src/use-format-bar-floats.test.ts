/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useFormatBarFloats } from "@/text-editor-core/src/use-format-bar-floats";

const screen = vi.hoisted(() => ({ narrow: false }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => screen.narrow }));

const floats = (floating: boolean | "wide" | undefined, onSelection = false) =>
  renderHook(() => useFormatBarFloats(floating, onSelection)).result.current;

describe("useFormatBarFloats", () => {
  it("floats always when asked (Mail's compose), wide only from md (Docs)", () => {
    screen.narrow = false;
    expect(floats(true)).toBe(true);
    expect(floats("wide")).toBe(true);
    screen.narrow = true;
    expect(floats(true)).toBe(true);
    expect(floats("wide")).toBe(false);
  });

  it("never floats on top while the bar follows the selection, nor when not asked", () => {
    screen.narrow = false;
    expect(floats(true, true)).toBe(false);
    expect(floats(undefined)).toBe(false);
    expect(floats(false)).toBe(false);
  });
});
