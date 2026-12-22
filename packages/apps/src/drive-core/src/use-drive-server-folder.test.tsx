import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DriveAPIOperations, DriveUIData } from "@/lib/files/drive-types";
import type { LiveRing } from "@/lib/live/use-live-pull";
import { useDriveServerFolder } from "@/drive-core/src/use-drive-server-folder";

const rings: { pull: (ring: LiveRing) => unknown; enabled: boolean }[] = [];
vi.mock("@/lib/live/use-live-pull", () => ({
  useLivePull: (
    _name: string,
    pull: (ring: LiveRing) => unknown,
    options?: { enabled?: boolean },
  ) => {
    rings.push({ pull, enabled: options?.enabled ?? true });
  },
}));

const ring = (fileNode: string) => rings.at(-1)!.pull({ states: { FileNode: fileNode } });

function listing(): DriveUIData {
  return { cwd: "/groups/acme/Launch", directory: { entries: [] } } as unknown as DriveUIData;
}

function setup(changeDir = vi.fn(async () => listing())) {
  const showError = vi.fn();
  const operations = { changeDir } as unknown as DriveAPIOperations;
  const setFiles = vi.fn();
  const commitView = vi.fn();
  const groupRootNames = new Set(["acme"]);
  renderHook(() =>
    useDriveServerFolder({
      enabled: true,
      operations,
      folderViewPath: "Groups/acme/Launch",
      currentUsername: "gina",
      groupRootNames,
      setFiles,
      commitView,
      showError,
      bootFolderPath: null,
    }),
  );
  return { changeDir, showError };
}

afterEach(() => {
  cleanup();
  rings.length = 0;
});

describe("useDriveServerFolder (#2983)", () => {
  it("lists the open folder again when the pushed FileNode state changes", async () => {
    const { changeDir } = setup();
    await waitFor(() => expect(changeDir).toHaveBeenCalledTimes(1));
    expect(rings.at(-1)!.enabled).toBe(true);

    // The first ring is the baseline; the same state again is no change.
    act(() => void ring("s1"));
    act(() => void ring("s1"));
    expect(changeDir).toHaveBeenCalledTimes(1);

    act(() => void ring("s2"));
    await waitFor(() => expect(changeDir).toHaveBeenCalledTimes(2));
  });

  it("keeps the rows and shows no error when the refresh fails", async () => {
    const changeDir = vi.fn(async () => listing());
    const { showError } = setup(changeDir);
    await waitFor(() => expect(changeDir).toHaveBeenCalledTimes(1));
    changeDir.mockRejectedValueOnce(new Error("offline"));
    act(() => void ring("s1"));
    act(() => void ring("s2"));
    await waitFor(() => expect(changeDir).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(showError).not.toHaveBeenCalled();
  });
});
