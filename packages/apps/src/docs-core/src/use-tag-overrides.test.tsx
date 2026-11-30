import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useTagOverrides } from "@/docs-core/src/use-tag-overrides";
import type { DriveFile } from "@/lib/files/drive-models";

function file(id: string, tags: string[]): DriveFile {
  return {
    id,
    title: id,
    category: "File",
    date: "",
    excerpt: "",
    body: [],
    notebook: "",
    tags,
    wordCount: 0,
    parent: "My Drive",
    kind: "doc",
    size: "1 B",
  };
}

describe("useTagOverrides (#2402)", () => {
  it("shows changed tags at once, and drops them when the rows catch up or the write fails", () => {
    const { result, rerender } = renderHook(({ files }) => useTagOverrides(files), {
      initialProps: { files: [file("a", ["x"]), file("b", [])] },
    });

    act(() => result.current.set(new Map([["a", ["x", "y"]]])));
    expect(result.current.files[0]?.tags).toEqual(["x", "y"]);
    expect(result.current.files[1]?.tags).toEqual([]);

    // The rows re-read and now agree: the override goes away.
    rerender({ files: [file("a", ["y", "x"]), file("b", [])] });
    expect(result.current.files[0]?.tags).toEqual(["y", "x"]);

    act(() => result.current.set(new Map([["b", ["z"]]])));
    expect(result.current.files[1]?.tags).toEqual(["z"]);
    act(() => result.current.clear(["b"]));
    expect(result.current.files[1]?.tags).toEqual([]);
  });
});
