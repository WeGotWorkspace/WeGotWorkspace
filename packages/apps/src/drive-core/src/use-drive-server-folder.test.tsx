import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DriveFile } from "@/lib/files/drive-models";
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

function listing(...names: string[]): DriveUIData {
  return {
    cwd: "/groups/acme/Launch",
    directory: {
      files: names.map((name) => ({
        name,
        path: `/groups/acme/Launch/${name}`,
        type: "file",
        size: 1,
        time: 1,
      })),
    },
  } as unknown as DriveUIData;
}

function setup(changeDir = vi.fn(async (..._args: unknown[]) => listing())) {
  const showError = vi.fn();
  const operations = { changeDir, listDirectory: changeDir } as unknown as DriveAPIOperations;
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
  return { changeDir, showError, setFiles };
}

afterEach(() => {
  cleanup();
  rings.length = 0;
});

describe("useDriveServerFolder (#2983)", () => {
  it("lists the open folder again on the first ring and when the state changes", async () => {
    const { changeDir } = setup();
    await waitFor(() => expect(changeDir).toHaveBeenCalledTimes(1));
    expect(rings.at(-1)!.enabled).toBe(true);

    await act(async () => void (await ring("s1")));
    expect(changeDir).toHaveBeenCalledTimes(2);
    // The same state again is no change.
    await act(async () => void (await ring("s1")));
    expect(changeDir).toHaveBeenCalledTimes(2);

    await act(async () => void (await ring("s2")));
    expect(changeDir).toHaveBeenCalledTimes(3);
  });

  it("drops rows the refreshed listing no longer has and keeps rows on their way", async () => {
    const changeDir = vi.fn(async (..._args: unknown[]) => listing("a.md"));
    const { setFiles } = setup(changeDir);
    await waitFor(() => expect(setFiles).toHaveBeenCalledTimes(1));
    const first = setFiles.mock.calls[0][0] as (previous: DriveFile[]) => DriveFile[];
    const afterOpen = first([]);
    const upload = { id: "tmp-1", title: "up.md", parent: afterOpen[0].parent } as DriveFile;

    changeDir.mockResolvedValueOnce(listing("b.md"));
    await act(async () => void (await ring("s1")));
    const refresh = setFiles.mock.calls.at(-1)![0] as (previous: DriveFile[]) => DriveFile[];
    const names = refresh([...afterOpen, upload]).map((file) => file.title);
    expect(names).toContain("b.md");
    expect(names).toContain("up.md");
    expect(names).not.toContain("a.md");
  });

  it("writes no rows from an open listing that ends after a newer refresh", async () => {
    let resolveOpen!: (data: DriveUIData) => void;
    const changeDir = vi.fn(
      (..._args: unknown[]) =>
        new Promise<DriveUIData>((resolve) => {
          resolveOpen = resolve;
        }),
    );
    const { setFiles } = setup(changeDir);
    await waitFor(() => expect(changeDir).toHaveBeenCalledTimes(1));
    const resolveFirst = resolveOpen;

    changeDir.mockResolvedValueOnce(listing("b.md"));
    await act(async () => void (await ring("s1")));
    expect(setFiles).toHaveBeenCalledTimes(1);

    await act(async () => resolveFirst(listing("a.md")));
    // The stale open listing writes nothing, so a.md does not come back.
    expect(setFiles).toHaveBeenCalledTimes(1);
  });

  it("applies an open listing when the newer refresh failed", async () => {
    let resolveOpen!: (data: DriveUIData) => void;
    const changeDir = vi.fn(
      (..._args: unknown[]) =>
        new Promise<DriveUIData>((resolve) => {
          resolveOpen = resolve;
        }),
    );
    const { setFiles } = setup(changeDir);
    await waitFor(() => expect(changeDir).toHaveBeenCalledTimes(1));
    const resolveFirst = resolveOpen;

    changeDir.mockRejectedValueOnce(new Error("offline"));
    await act(async () => void (await ring("s1")));
    expect(setFiles).not.toHaveBeenCalled();

    await act(async () => resolveFirst(listing("a.md")));
    expect(setFiles).toHaveBeenCalledTimes(1);
  });

  it("keeps the rows, shows no error and answers false when the refresh fails", async () => {
    const changeDir = vi.fn(async (..._args: unknown[]) => listing());
    const { showError } = setup(changeDir);
    await waitFor(() => expect(changeDir).toHaveBeenCalledTimes(1));
    changeDir.mockRejectedValueOnce(new Error("offline"));
    let answer: unknown;
    await act(async () => void (answer = await ring("s1")));
    expect(answer).toBe(false);
    expect(showError).not.toHaveBeenCalled();
    // The same state is tried again, not taken as handled.
    await act(async () => void (answer = await ring("s1")));
    expect(answer).toBe(true);
    expect(changeDir).toHaveBeenCalledTimes(3);
  });
});
