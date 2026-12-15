import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { SheetsVersionBody } from "./sheets-version-body";

const csv = (...lines: string[]) => `${lines.join("\n")}\n`;
const now = csv("item,price", "tea,2", "cake,4");
const version = csv("item,price", "tea,2", "cake,3");

describe("SheetsVersionBody", () => {
  beforeAll(() => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
  });

  it("shows the selected version's value in Compare with Now", () => {
    render(<SheetsVersionBody newer={now} older={version} selected="older" plainCsv />);
    expect(screen.queryByText("3")).not.toBeNull();
    expect(screen.queryByText("4")).toBeNull();
  });

  it("shows the newer side against the previous version", () => {
    render(<SheetsVersionBody newer={now} older={version} selected="newer" plainCsv />);
    expect(screen.queryByText("4")).not.toBeNull();
    expect(screen.queryByText("3")).toBeNull();
  });
});
