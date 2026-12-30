import { describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { DriveShareAtPath } from "@wgw/openapi-types/drive-types";
import type { DriveShareOperations } from "@/lib/files/drive-types";
import { mockDriveShareAtPath } from "@/lib/api/mock/drive-share-fixtures";
import { ownHomeRights, useDriveShareMyRights } from "./use-drive-share-my-rights";

const viewRights = {
  mayView: true,
  mayComment: false,
  mayReview: false,
  mayEditContent: false,
  mayManageStructure: false,
  mayShare: false,
};

function mockAtPath(myRights: DriveShareAtPath["myRights"]): DriveShareOperations {
  const atPath: DriveShareAtPath = {
    ...mockDriveShareAtPath,
    path: "/users/bob/docs/plan.md",
    myRights,
  };
  return {
    getAtPath: vi.fn(async () => atPath),
  } as unknown as DriveShareOperations;
}

describe("useDriveShareMyRights", () => {
  it("returns view-only myRights from at-path", async () => {
    const operations = mockAtPath(viewRights);
    const { result } = renderHook(() =>
      useDriveShareMyRights({
        path: "/users/bob/docs/plan.md",
        operations,
        enabled: true,
      }),
    );

    await waitFor(() => {
      expect(result.current.myRights).toEqual(viewRights);
    });
    expect(result.current.mayShare).toBe(false);
    expect(result.current.mayManageStructure).toBe(false);
    expect(operations.getAtPath).toHaveBeenCalled();
  });

  it("stays null when disabled", () => {
    const operations = mockAtPath(viewRights);
    const { result } = renderHook(() =>
      useDriveShareMyRights({
        path: "/users/bob/docs/plan.md",
        operations,
        enabled: false,
      }),
    );

    expect(result.current.myRights).toBeNull();
    expect(result.current.mayShare).toBeUndefined();
    expect(result.current.mayManageStructure).toBeUndefined();
    expect(operations.getAtPath).not.toHaveBeenCalled();
  });

  it("resolves the owner's own file at once, without a request", () => {
    const operations = mockAtPath(viewRights);
    const seen: (boolean | undefined)[] = [];
    const { result } = renderHook(() => {
      const rights = useDriveShareMyRights({
        path: "/users/Demo.User/sheets/budget.ycsv",
        operations,
        username: "demo.user",
      });
      seen.push(rights.myRights?.mayEditContent);
      return rights;
    });

    expect(seen[0]).toBe(true);
    expect(result.current.myRights?.mayComment).toBe(true);
    expect(result.current.mayShare).toBe(true);
    expect(result.current.loading).toBe(false);
    expect(operations.getAtPath).not.toHaveBeenCalled();
  });

  it("asks the server for someone else's file, a Team's, Notes and the drive root", () => {
    expect(ownHomeRights("/users/bob/plan.md", "demo.user")).toBeNull();
    expect(ownHomeRights("/groups/team/plan.md", "demo.user")).toBeNull();
    expect(ownHomeRights("/users/demo.user/.notes/a.md", "demo.user")).toBeNull();
    expect(ownHomeRights("/users/demo.user", "demo.user")).toBeNull();
    expect(ownHomeRights("/users/demo.user/plan.md", "")).toBeNull();
    expect(ownHomeRights("users/demo.user/plan.md/", "demo.user")?.mayEditContent).toBe(true);
  });

  it("is loading from the first render until the answer, with no rights in between", async () => {
    const operations = mockAtPath(viewRights);
    const states: { rights: unknown; loading: boolean }[] = [];
    const { result } = renderHook(() => {
      const rights = useDriveShareMyRights({
        path: "/users/bob/docs/plan.md",
        operations,
        username: "demo.user",
      });
      states.push({ rights: rights.myRights, loading: rights.loading });
      return rights;
    });

    expect(states[0]).toEqual({ rights: null, loading: true });
    await waitFor(() => expect(result.current.myRights).toEqual(viewRights));
    // Never a rights object other than the answer, never "not loading" without one.
    for (const state of states) {
      if (state.rights === null) expect(state.loading).toBe(true);
      else expect(state.rights).toEqual(viewRights);
    }
  });

  it("does not show the previous file's rights for the next file", async () => {
    let answer: (value: DriveShareAtPath) => void = () => undefined;
    const getAtPath = vi.fn(async (path: string) =>
      path.endsWith("view.md")
        ? { ...mockDriveShareAtPath, path, myRights: viewRights }
        : new Promise<DriveShareAtPath>((resolve) => {
            answer = resolve;
          }),
    );
    const operations = { getAtPath } as unknown as DriveShareOperations;
    const { result, rerender } = renderHook(
      ({ path }) => useDriveShareMyRights({ path, operations }),
      { initialProps: { path: "/users/bob/view.md" } },
    );
    await waitFor(() => expect(result.current.myRights).toEqual(viewRights));

    rerender({ path: "/users/bob/edit.md" });
    expect(result.current.myRights).toBeNull();
    expect(result.current.loading).toBe(true);

    const editRights = { ...viewRights, mayEditContent: true, mayComment: true };
    await act(async () => {
      answer({ ...mockDriveShareAtPath, path: "/users/bob/edit.md", myRights: editRights });
    });
    expect(result.current.myRights).toEqual(editRights);
  });
});
