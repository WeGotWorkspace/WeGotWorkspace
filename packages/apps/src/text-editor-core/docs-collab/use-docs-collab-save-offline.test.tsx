/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MutableRefObject } from "react";
import * as Y from "yjs";
import type { DocsCollabSessionRefs } from "./docs-collab-types";
import { markTextFieldsDoc } from "./docs-collab-text-fields";

const persistCollabSave = vi.hoisted(() => vi.fn());

const online = vi.hoisted(() => ({ value: true }));

vi.mock("@/lib/offline/core/browser-online", () => ({
  getConnectivitySnapshot: () => online.value,
}));

vi.mock("./docs-collab-save-attempt", () => ({
  persistCollabSave,
}));

import { useDocsCollabSave } from "./use-docs-collab-save";

function ref<T>(value: T): MutableRefObject<T> {
  return { current: value };
}

function sessionRefs(): DocsCollabSessionRefs {
  return {
    meshRef: ref(null),
    ydocRef: ref(new Y.Doc()),
    awarenessRef: ref(null),
    persistenceRef: ref({
      set: vi.fn(async () => undefined),
      del: vi.fn(async () => undefined),
    } as never),
    pendingMarkdownRef: ref(""),
    seedDoneRef: ref(false),
    saveTimerRef: ref(null),
    seedTimerRef: ref(null),
    getMarkdownRef: ref(() => "typed while the server hiccuped"),
    joinGenerationRef: ref(0),
    reconnectGenerationRef: ref(0),
    authTokenRef: ref(undefined),
    failedSinceRef: ref(new Map()),
    saveFailedRef: ref(false),
    wireRef: ref({} as never),
    seedContentRef: ref(undefined),
    joinedRoomRef: ref(null),
    reconnectInFlightRef: ref(false),
    saveInFlightRef: ref(false),
    saveRetryMsRef: ref(0),
    nextSaveAttemptAtRef: ref(0),
    saveTerminalKindRef: ref(null),
    localDirtySinceLastSaveRef: ref(true),
    pendingServerSaveRef: ref(false),
    externalWriteHoldRef: ref(false),
    externalWriteSeenRef: ref<string | null>(null),
    markdownOverrideRef: ref(null),
    lastKnownMarkdownRef: ref(""),
    lastSuccessfulSaveSignatureRef: ref(null),
    sessionRef: ref(null),
    tabSyncRef: ref(null),
    rereadServerRef: ref(null),
    roomWakeRef: ref(null),
  };
}

describe("useDocsCollabSave offline", () => {
  beforeEach(() => {
    online.value = false;
    persistCollabSave.mockReset();
  });

  afterEach(() => {
    online.value = true;
  });

  it("marks an edit back to the last known text unsaved (a note emptied offline)", async () => {
    const refs = sessionRefs();
    // The Y.Doc listener saw the local edit; the text equals the initial "".
    refs.localDirtySinceLastSaveRef.current = true;
    refs.lastKnownMarkdownRef.current = "";
    const { result } = renderHook(() =>
      useDocsCollabSave({
        refs,
        room: "note-uid-1",
        urls: { signalUrl: "/events", documentUrl: "/notes/items/1", yjsUrl: "/y", room: "n1" },
        setDocStatus: vi.fn(),
        setLastSavedAt: vi.fn(),
        setPendingSync: vi.fn(),
        setFailedSync: vi.fn(),
      }),
    );

    await act(async () => {
      result.current.onMarkdownChange(() => "");
      await Promise.resolve();
    });

    expect(refs.persistenceRef.current?.set).toHaveBeenCalledWith("pendingServerSave", 1);
  });

  it("marks an offline text-fields edit pending without a markdown getter", async () => {
    const refs = sessionRefs();
    markTextFieldsDoc(refs.ydocRef.current!);
    refs.getMarkdownRef.current = null;
    refs.localDirtySinceLastSaveRef.current = true;
    const { result } = renderHook(() =>
      useDocsCollabSave({
        refs,
        room: "task-uid-1",
        urls: { signalUrl: "/events", documentUrl: "/tasks/1", yjsUrl: "/y", room: "t1" },
        setDocStatus: vi.fn(),
        setLastSavedAt: vi.fn(),
        setPendingSync: vi.fn(),
        setFailedSync: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.persistToServer();
    });

    expect(refs.persistenceRef.current?.set).toHaveBeenCalledWith("pendingServerSave", 1);
  });

  it("starts no save and marks nothing pending while locked", async () => {
    const refs = sessionRefs();
    refs.localDirtySinceLastSaveRef.current = false;
    const props = { readOnly: true };
    const { result, rerender } = renderHook(
      ({ readOnly }) =>
        useDocsCollabSave({
          refs,
          room: "sheet-1",
          urls: { signalUrl: "/events", documentUrl: "/files/1", yjsUrl: "/y", room: "s1" },
          setDocStatus: vi.fn(),
          setLastSavedAt: vi.fn(),
          setPendingSync: vi.fn(),
          setFailedSync: vi.fn(),
          readOnly,
        }),
      { initialProps: props },
    );

    await act(async () => {
      result.current.onMarkdownChange(() => "typed while locked");
      await Promise.resolve();
    });
    expect(refs.persistenceRef.current?.set).not.toHaveBeenCalled();
    expect(refs.localDirtySinceLastSaveRef.current).toBe(false);
    expect(refs.lastKnownMarkdownRef.current).toBe("");

    rerender({ readOnly: false });
    await act(async () => {
      result.current.onMarkdownChange(() => "typed once editable");
      await Promise.resolve();
    });
    expect(refs.persistenceRef.current?.set).toHaveBeenCalledWith("pendingServerSave", 1);
  });
});

describe("useDocsCollabSave reads no text per key (#3266)", () => {
  beforeEach(() => {
    online.value = true;
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function hook(refs: DocsCollabSessionRefs) {
    return renderHook(() =>
      useDocsCollabSave({
        refs,
        room: "doc-uid-1",
        urls: { signalUrl: "/events", documentUrl: "/docs/1", yjsUrl: "/y", room: "d1" },
        setDocStatus: vi.fn(),
        setLastSavedAt: vi.fn(),
        setPendingSync: vi.fn(),
        setFailedSync: vi.fn(),
      }),
    ).result;
  }

  it("arms the save without serialising while the Y.Doc listener marked the edit", () => {
    const refs = sessionRefs();
    refs.localDirtySinceLastSaveRef.current = true;
    const getMarkdown = vi.fn(() => "a long document");
    hook(refs).current.onMarkdownChange(getMarkdown);

    expect(getMarkdown).not.toHaveBeenCalled();
    expect(refs.getMarkdownRef.current).toBe(getMarkdown);
    expect(refs.saveTimerRef.current).not.toBeNull();
  });

  it("reads the text when the edit is not marked yet, and saves when it changed", () => {
    const refs = sessionRefs();
    refs.localDirtySinceLastSaveRef.current = false;
    refs.lastKnownMarkdownRef.current = "before";
    const getMarkdown = vi.fn(() => "after");
    hook(refs).current.onMarkdownChange(getMarkdown);

    expect(getMarkdown).toHaveBeenCalledTimes(1);
    expect(refs.localDirtySinceLastSaveRef.current).toBe(true);
    expect(refs.lastKnownMarkdownRef.current).toBe("after");
    expect(refs.saveTimerRef.current).not.toBeNull();
  });
});
