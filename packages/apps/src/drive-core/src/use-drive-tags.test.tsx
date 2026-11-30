import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useDriveTags } from "@/drive-core/src/use-drive-tags";
import type { DriveListState } from "@/drive-core/src/use-drive-list";
import type { DriveShellState } from "@/drive-core/src/use-drive-shell";

function file(id: string, mayEditContent: boolean, mayManageStructure: boolean) {
  return { id, apiPath: `/${id}`, tags: [], mayEditContent, mayManageStructure };
}

describe("useDriveTags bulk dialog (#2402)", () => {
  it("does not open later when Tag was clicked with nothing writable selected", () => {
    const files = [file("ro", false, false), file("rw", true, true)];
    const shell = {
      files,
      setFiles: vi.fn(),
      view: "files",
      operations: { setTags: vi.fn() },
      currentUsername: "me",
      groupRootNames: [],
      inTrashView: false,
    } as unknown as DriveShellState;
    const make = (selectedIds: string[]) =>
      ({
        fileById: (id: string) => files.find((f) => f.id === id),
        queueMutation: vi.fn(),
        selectedIds,
      }) as unknown as DriveListState;
    const { result, rerender } = renderHook(
      ({ ids }: { ids: string[] }) => useDriveTags({ shell, list: make(ids) }),
      { initialProps: { ids: ["ro"] } },
    );
    act(() => result.current.openBulk());
    expect(result.current.bulkDialog.open).toBe(false);
    rerender({ ids: ["rw"] });
    expect(result.current.bulkDialog.open).toBe(false);
  });
});
