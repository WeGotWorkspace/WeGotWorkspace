import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DocsCollabSessionRefs } from "@/text-editor-core/docs-collab/docs-collab-types";
import { settleDocumentGone } from "@/text-editor-core/docs-collab/docs-collab-gone";
import { useSheetsAccessEnded } from "./use-sheets-access-ended";

const clearDocsCollabOfflinePersistence = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/collab/docs-collab-persistence", () => ({ clearDocsCollabOfflinePersistence }));
vi.mock("@/lib/offline/core/external-account-wipe", () => ({
  wipeExternalAccountCopies: vi.fn(async () => undefined),
}));

const PATH = "/users/bob/budget.ycsv";

describe("useSheetsAccessEnded", () => {
  beforeEach(() => clearDocsCollabOfflinePersistence.mockClear());

  it("is open until something ends it", () => {
    const { result } = renderHook(() =>
      useSheetsAccessEnded({ filePath: PATH, refused: false, ownFile: false }),
    );
    expect(result.current.ended).toBe(false);
    expect(clearDocsCollabOfflinePersistence).not.toHaveBeenCalled();
  });

  it("ends when the server refuses the rights, and drops this device's copy", () => {
    const { result } = renderHook(() =>
      useSheetsAccessEnded({ filePath: PATH, refused: true, ownFile: false }),
    );
    expect(result.current.ended).toBe(true);
    expect(clearDocsCollabOfflinePersistence).toHaveBeenCalledWith(PATH);
  });

  it("ends when collab finds the file gone (404 on reload) while it is open", () => {
    const { result } = renderHook(() =>
      useSheetsAccessEnded({ filePath: PATH, refused: false, ownFile: false }),
    );
    const refs = {
      saveTerminalKindRef: { current: null },
      saveRetryMsRef: { current: 0 },
      nextSaveAttemptAtRef: { current: 0 },
    } as unknown as DocsCollabSessionRefs;
    const setDocStatus = vi.fn();

    act(() => {
      // As sheets-app wires it: `onDocumentGone: () => endAccess(filePath)`.
      settleDocumentGone(
        refs,
        {
          room: "users/bob/budget.ycsv",
          signalUrl: "/signal",
          documentUrl: "/document",
          yjsUrl: "/yjs",
          onDocumentGone: () => result.current.end(PATH),
        },
        setDocStatus,
      );
    });

    expect(result.current.ended).toBe(true);
    expect(refs.nextSaveAttemptAtRef.current).toBe(Number.POSITIVE_INFINITY);
    expect(clearDocsCollabOfflinePersistence).toHaveBeenCalledWith(PATH);
  });

  it("keeps the user's own file on the device", () => {
    const { result } = renderHook(() =>
      useSheetsAccessEnded({ filePath: "/users/demo/own.ycsv", refused: false, ownFile: true }),
    );
    act(() => result.current.end("/users/demo/own.ycsv"));
    expect(result.current.ended).toBe(true);
    expect(clearDocsCollabOfflinePersistence).not.toHaveBeenCalled();
  });

  it("a report for another file does not end this one; try again reopens", () => {
    const { result } = renderHook(() =>
      useSheetsAccessEnded({ filePath: PATH, refused: false, ownFile: false }),
    );
    act(() => result.current.end("/users/bob/other.ycsv"));
    expect(result.current.ended).toBe(false);
    act(() => result.current.end(PATH));
    expect(result.current.ended).toBe(true);
    act(() => result.current.reset());
    expect(result.current.ended).toBe(false);
  });
});
