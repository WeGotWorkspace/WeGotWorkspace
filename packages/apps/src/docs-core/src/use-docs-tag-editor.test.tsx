import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDocsTagEditor } from "@/docs-core/src/use-docs-tag-editor";
import type { QueueMutation } from "@/hooks/use-queued-mutation";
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
  it("offers a Tags action, opens the dialog on the item and writes deltas", async () => {
    const setTags = vi.fn(async () => ["client-a", "review"]);
    const operations = { setTags } as unknown as DriveAPIOperations;
    const row = file();
    const { result } = renderHook(() =>
      useDocsTagEditor({ operations, files: [row], inTrash: false, username: "" }),
    );

    const [action] = result.current.actionsFor(row);
    expect(action?.id).toBe("tags");
    expect(result.current.dialog.open).toBe(false);

    act(() => action?.onClick?.());
    expect(result.current.dialog.open).toBe(true);
    expect(result.current.dialog.tags).toEqual(["client-a"]);

    await act(async () => result.current.dialog.onAdd("review"));
    expect(setTags).toHaveBeenCalledWith(
      { path: "/users/ada/a.md", tagsAdd: ["review"] },
      expect.anything(),
    );
    await act(async () => result.current.dialog.onRemove("client-a"));
    expect(setTags).toHaveBeenLastCalledWith(
      { path: "/users/ada/a.md", tagsRemove: ["client-a"] },
      expect.anything(),
    );
  });

  it("offers nothing in Trash, without setTags, or for a view-level item", () => {
    const withOps = { setTags: vi.fn() } as unknown as DriveAPIOperations;
    const trash = renderHook(() =>
      useDocsTagEditor({ operations: withOps, files: [], inTrash: true, username: "" }),
    );
    expect(trash.result.current.actionsFor(file())).toEqual([]);
    const none = renderHook(() =>
      useDocsTagEditor({ operations: undefined, files: [], inTrash: false, username: "" }),
    );
    expect(none.result.current.actionsFor(file())).toEqual([]);
    const view = renderHook(() =>
      useDocsTagEditor({ operations: withOps, files: [], inTrash: false, username: "" }),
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
      useDocsTagEditor({ operations, files: [a, b, ro], inTrash: false, username: "" }),
    );
    expect(result.current.bulkEnabled).toBe(true);

    act(() => result.current.openBulk(["a", "b", "ro"]));
    expect(result.current.dialog).toMatchObject({ open: true, count: 2, skipped: 1 });
    expect(result.current.dialog.tags).toEqual(["client-a"]);

    await act(async () => result.current.dialog.onAdd("review"));
    expect(setTags).toHaveBeenCalledTimes(2);
    expect(setTags).toHaveBeenCalledWith(
      { path: "/users/ada/a.md", tagsAdd: ["review"] },
      expect.anything(),
    );
    expect(setTags).toHaveBeenCalledWith(
      { path: "/users/ada/b.md", tagsAdd: ["review"] },
      expect.anything(),
    );
  });

  it("goes through the undo queue and Undo takes back only the items that landed", async () => {
    const setTags = vi.fn(async () => []);
    const operations = { setTags } as unknown as DriveAPIOperations;
    const row = file();
    let queued: Parameters<QueueMutation>[0] | null = null;
    const queueMutation: QueueMutation = (args) => {
      queued = args;
    };
    const { result } = renderHook(() =>
      useDocsTagEditor({ operations, files: [row], inTrash: false, username: "", queueMutation }),
    );
    act(() => result.current.actionsFor(row)[0]?.onClick?.());

    void result.current.dialog.onAdd("review");
    expect(queued).not.toBeNull();
    expect(setTags).not.toHaveBeenCalled();

    const marked: string[] = [];
    await act(async () => {
      await (
        queued as unknown as { execute: (s: AbortSignal, m: (k: string) => void) => Promise<void> }
      ).execute(new AbortController().signal, (key) => marked.push(key));
    });
    expect(marked).toEqual(["/users/ada/a.md"]);

    setTags.mockClear();
    await (
      queued as unknown as { revert: (c: ReadonlySet<string> | null) => Promise<void> }
    ).revert(new Set(["/users/ada/a.md"]));
    expect(setTags).toHaveBeenCalledWith({ path: "/users/ada/a.md", tagsRemove: ["review"] });
  });

  it("tells the person when no selected item may be tagged, and opens nothing", () => {
    showError.mockClear();
    const operations = { setTags: vi.fn() } as unknown as DriveAPIOperations;
    const readOnly = file({ mayManageStructure: false, mayEditContent: false });
    const { result } = renderHook(() =>
      useDocsTagEditor({ operations, files: [readOnly], inTrash: false, username: "" }),
    );
    act(() => result.current.openBulk([readOnly.id]));
    expect(result.current.dialog.open).toBe(false);
    expect(showError).toHaveBeenCalledTimes(1);
  });
});
