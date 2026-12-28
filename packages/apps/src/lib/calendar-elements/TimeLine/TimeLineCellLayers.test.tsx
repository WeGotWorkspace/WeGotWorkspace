import { describe, expect, it } from "vitest";
import { nothing, render, type TemplateResult } from "lit";
import { backdropFragments, markerFragments } from "./TimeLineCellLayers";

const pct = (local: number) => (local / 100) * 100;

function styles(fragments: TemplateResult[] | typeof nothing): string[] {
  if (fragments === nothing) return [];
  const host = document.createElement("div");
  render(fragments, host);
  return [...host.querySelectorAll<HTMLElement>("div")].map(
    (div) => div.getAttribute("style") ?? "",
  );
}

describe("backdropFragments", () => {
  it("clips a backdrop to each cell it crosses", () => {
    const backdrops = [{ start: 80, end: 130, color: "#f59e0b" }];
    expect(styles(backdropFragments(backdrops, 0, 100, pct))).toEqual([
      "--__backdrop-from:80%;--__backdrop-to:100%;--__backdrop-color:#f59e0b",
    ]);
    expect(styles(backdropFragments(backdrops, 1, 100, pct))).toEqual([
      "--__backdrop-from:0%;--__backdrop-to:30%;--__backdrop-color:#f59e0b",
    ]);
    expect(styles(backdropFragments(backdrops, 2, 100, pct))).toEqual([]);
  });

  it("draws nothing without backdrops", () => {
    expect(backdropFragments([], 0, 100, pct)).toBe(nothing);
  });
});

describe("markerFragments", () => {
  it("draws a marker in its own cell only", () => {
    expect(styles(markerFragments([150], 1, 1, 100, 300, pct))).toEqual(["--__marker-pos:50%"]);
    expect(styles(markerFragments([150], 1, 0, 100, 300, pct))).toEqual([]);
  });
});
