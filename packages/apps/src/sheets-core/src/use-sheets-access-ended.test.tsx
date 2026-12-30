import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DriveShareAtPath } from "@wgw/openapi-types/drive-types";
import type { DriveShareOperations } from "@/lib/files/drive-types";
import { mockDriveShareAtPath } from "@/lib/api/mock/drive-share-fixtures";
import type { DocsCollabSessionRefs } from "@/text-editor-core/docs-collab/docs-collab-types";
import { settleDocumentGone } from "@/text-editor-core/docs-collab/docs-collab-gone";
import { useDriveShareMyRights } from "@/drive-core/src/use-drive-share-my-rights";
import { useSheetsAccessEnded } from "./use-sheets-access-ended";

const clearDocsCollabOfflinePersistence = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/collab/docs-collab-persistence", () => ({ clearDocsCollabOfflinePersistence }));
vi.mock("@/lib/offline/core/external-account-wipe", () => ({
  wipeExternalAccountCopies: vi.fn(async () => undefined),
}));
vi.mock("@/hooks/use-connectivity", () => ({
  useConnectivity: () => ({ online: true, offlineReason: null }),
}));
vi.mock("@/drive-core/src/share-rights-memory", () => ({
  rememberShareRights: vi.fn(async () => undefined),
  recallShareRights: vi.fn(async () => null),
  forgetShareRights: vi.fn(async () => undefined),
}));
vi.mock("@/lib/live/use-live-pull", () => ({ useLivePull: () => undefined }));

const PATH = "/users/bob/budget.ycsv";
const EDIT = {
  mayView: true,
  mayComment: true,
  mayReview: true,
  mayEditContent: true,
  mayManageStructure: false,
  mayShare: false,
};
const answer: DriveShareAtPath = { ...mockDriveShareAtPath, path: PATH, myRights: EDIT };
const status = (code: number) => Object.assign(new Error(`failed (${code})`), { status: code });

/** Sheets' wiring (sheets-app.tsx): the rights hook, then the access hook on top. */
function openSheet(
  getAtPath: DriveShareOperations["getAtPath"],
  { moved = false, own = false } = {},
) {
  const operations = { getAtPath } as unknown as DriveShareOperations;
  const relocate = vi.fn(async () => moved);
  const view = renderHook(() => {
    const rights = useDriveShareMyRights({ path: PATH, operations, username: "carol" });
    const access = useSheetsAccessEnded({
      filePath: PATH,
      rights,
      refetchRights: rights.refetch,
      relocate,
      noRightsRead: own,
    });
    return { rights, access };
  });
  return { ...view, relocate };
}

/** What collab does on a 404 at load (`use-docs-collab-join`), with Sheets' `onDocumentGone`. */
function collab404(onDocumentGone: () => void) {
  const refs = {
    saveTerminalKindRef: { current: null },
    saveRetryMsRef: { current: 0 },
    nextSaveAttemptAtRef: { current: 0 },
  } as unknown as DocsCollabSessionRefs;
  settleDocumentGone(
    refs,
    { room: PATH.slice(1), signalUrl: "/s", documentUrl: "/d", yjsUrl: "/y", onDocumentGone },
    vi.fn(),
  );
}

describe("useSheetsAccessEnded", () => {
  beforeEach(() => clearDocsCollabOfflinePersistence.mockClear());
  afterEach(() => vi.useRealTimers());

  it("one collab 404, then a re-check that finds the rights: stays open and rejoins", async () => {
    const getAtPath = vi.fn().mockResolvedValue(answer);
    const { result, relocate } = openSheet(getAtPath);
    await waitFor(() => expect(result.current.rights.answered).toBe(true));

    act(() => collab404(() => result.current.access.collabTrouble(PATH)));

    await waitFor(() => expect(result.current.access.collabEpoch).toBe(1));
    expect(relocate).toHaveBeenCalledTimes(1);
    expect(getAtPath).toHaveBeenCalledTimes(2);
    expect(result.current.access.ended).toBe(false);
    expect(result.current.rights.myRights).toEqual(EDIT);
  });

  it("a definitive refusal on the re-check closes it and keeps the local copy", async () => {
    const getAtPath = vi.fn().mockResolvedValueOnce(answer).mockRejectedValue(status(403));
    const { result } = openSheet(getAtPath);
    await waitFor(() => expect(result.current.rights.answered).toBe(true));

    act(() => collab404(() => result.current.access.collabTrouble(PATH)));

    await waitFor(() => expect(result.current.access.ended).toBe(true));
    expect(result.current.rights.myRights).toBeNull();
    expect(result.current.access.collabEpoch).toBe(0);
    expect(clearDocsCollabOfflinePersistence).not.toHaveBeenCalled();
  });

  it("a re-check that fails to reach the server does not close it; the retry decides", async () => {
    vi.useFakeTimers();
    const getAtPath = vi
      .fn()
      .mockResolvedValueOnce(answer)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(answer);
    const { result } = openSheet(getAtPath);
    await act(async () => {});
    expect(result.current.rights.answered).toBe(true);

    await act(async () => {
      collab404(() => result.current.access.collabTrouble(PATH));
    });
    await act(async () => {});
    expect(getAtPath).toHaveBeenCalledTimes(2);
    expect(result.current.access.ended).toBe(false);
    expect(result.current.access.collabEpoch).toBe(0);
    // The rights shown stay until an answer replaces them.
    expect(result.current.rights.myRights).toEqual(EDIT);

    await act(async () => vi.advanceTimersByTime(1_000));
    expect(getAtPath).toHaveBeenCalledTimes(3);
    expect(result.current.access.collabEpoch).toBe(1);
    expect(result.current.access.ended).toBe(false);
  });

  it("a file that moved is followed, without asking for the rights", async () => {
    const getAtPath = vi.fn().mockResolvedValue(answer);
    const { result, relocate } = openSheet(getAtPath, { moved: true });
    await waitFor(() => expect(result.current.rights.answered).toBe(true));

    await act(async () => result.current.access.collabTrouble(PATH));
    expect(relocate).toHaveBeenCalledTimes(1);
    expect(getAtPath).toHaveBeenCalledTimes(1);
    expect(result.current.access.ended).toBe(false);
  });

  it("a report for another path is ignored", async () => {
    const getAtPath = vi.fn().mockResolvedValue(answer);
    const { result, relocate } = openSheet(getAtPath);
    await waitFor(() => expect(result.current.rights.answered).toBe(true));

    await act(async () => result.current.access.collabTrouble("/users/bob/other.ycsv"));
    expect(relocate).not.toHaveBeenCalled();
    expect(getAtPath).toHaveBeenCalledTimes(1);
  });
});
