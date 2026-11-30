import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDocsTagEditor } from "@/docs-core/src/use-docs-tag-editor";
import type { DriveFile } from "@/lib/files/drive-models";
import type { DriveAPIOperations } from "@/lib/files/drive-types";

const showError = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-app-toast", () => ({
  useAppToast: () => ({ show: vi.fn(), showError }),
}));

afterEach(cleanup);

function file(extra: Partial<DriveFile> = {}): DriveFile {
  return {
    id: "a.md",
    title: "a.md",
    category: "File",
    date: "",
    excerpt: "",
    body: [],
    notebook: "",
    tags: ["client-a"],
    wordCount: 0,
    parent: "My Drive",
    kind: "doc",
    size: "1 B",
    apiPath: "/users/ada/a.md",
    ...extra,
  };
}

describe("useDocsTagEditor (#2402)", () => {
  it("offers a Tags action, opens the dialog on the item and writes deltas", () => {
    const setTags = vi.fn(async () => ["client-a", "review"]);
    const operations = { setTags } as unknown as DriveAPIOperations;
    const row = file();
    const { result } = renderHook(() =>
      useDocsTagEditor({ operations, files: [row], inTrash: false }),
    );

    const [action] = result.current.actionsFor(row);
    expect(action?.id).toBe("tags");
    expect(result.current.dialog.open).toBe(false);

    act(() => action?.onClick?.());
    expect(result.current.dialog.open).toBe(true);
    expect(result.current.dialog.tags).toEqual(["client-a"]);

    act(() => result.current.dialog.onAdd("review"));
    expect(setTags).toHaveBeenCalledWith({ path: "/users/ada/a.md", tagsAdd: ["review"] });
    act(() => result.current.dialog.onRemove("client-a"));
    expect(setTags).toHaveBeenLastCalledWith({ path: "/users/ada/a.md", tagsRemove: ["client-a"] });
  });

  it("offers nothing in Trash, without setTags, or for a view-level item", () => {
    const withOps = { setTags: vi.fn() } as unknown as DriveAPIOperations;
    const trash = renderHook(() =>
      useDocsTagEditor({ operations: withOps, files: [], inTrash: true }),
    );
    expect(trash.result.current.actionsFor(file())).toEqual([]);
    const none = renderHook(() =>
      useDocsTagEditor({ operations: undefined, files: [], inTrash: false }),
    );
    expect(none.result.current.actionsFor(file())).toEqual([]);
    const view = renderHook(() =>
      useDocsTagEditor({ operations: withOps, files: [], inTrash: false }),
    );
    expect(
      view.result.current.actionsFor(file({ mayManageStructure: false, mayEditContent: false })),
    ).toEqual([]);
  });

  it("bulk: writes to every item the person may tag and counts the read-only ones", async () => {
    const setTags = vi.fn(async () => []);
    const operations = { setTags } as unknown as DriveAPIOperations;
    const a = file({ id: "a", apiPath: "/users/ada/a.md" });
    const b = file({ id: "b", apiPath: "/users/ada/b.md", tags: [] });
    const ro = file({
      id: "ro",
      apiPath: "/users/ada/ro.md",
      mayManageStructure: false,
      mayEditContent: false,
    });
    const { result } = renderHook(() =>
      useDocsTagEditor({ operations, files: [a, b, ro], inTrash: false }),
    );
    expect(result.current.bulkEnabled).toBe(true);

    act(() => result.current.openBulk(["a", "b", "ro"]));
    expect(result.current.bulkDialog).toMatchObject({ open: true, count: 2, skipped: 1 });
    expect(result.current.bulkDialog.tags).toEqual(["client-a"]);

    await act(async () => result.current.bulkDialog.onAdd("review"));
    expect(setTags).toHaveBeenCalledTimes(2);
    expect(setTags).toHaveBeenCalledWith({ path: "/users/ada/a.md", tagsAdd: ["review"] });
    expect(setTags).toHaveBeenCalledWith({ path: "/users/ada/b.md", tagsAdd: ["review"] });
  });

  it("tells the person when no selected item may be tagged, and opens nothing", () => {
    showError.mockClear();
    const operations = { setTags: vi.fn() } as unknown as DriveAPIOperations;
    const readOnly = file({ mayManageStructure: false, mayEditContent: false });
    const { result } = renderHook(() =>
      useDocsTagEditor({ operations, files: [readOnly], inTrash: false }),
    );
    act(() => result.current.openBulk([readOnly.id]));
    expect(result.current.bulkDialog.open).toBe(false);
    expect(showError).toHaveBeenCalledTimes(1);
  });
});
