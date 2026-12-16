import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createNotesAppBootstrap } from "@/lib/api/mock/notes-bootstrap";
import { mockWorkspaceSession } from "@/lib/api/mock/workspace-session-mock";
import { defaultNotesLabels } from "@/notes-core/src/notes-labels";
import { useNotesAPI } from "./use-notes-api";
import type { NotesApiSource } from "./notes-api-source";

const bootstrap = createNotesAppBootstrap({
  session: {
    ...mockWorkspaceSession,
    user: { ...mockWorkspaceSession.user, username: "demo@example.com" },
  },
});

const mockPatchBootstrap = vi.fn();
const mockLoadBootstrap = vi.fn();
const mockFlush = vi.fn();
const mockOnReconnect = vi.fn();
const mockInbound = vi.fn();
const mockShow = vi.fn();
const mockShowError = vi.fn();
const mockInitialize = vi.fn();
const mockStartPolling = vi.fn();
const mockStopPolling = vi.fn();
let mockOnline = true;
let mockLiveApiEnabled = false;

vi.mock("@/lib/live/use-hybrid-bootstrap", () => ({
  useHybridBootstrap: () => ({
    phase: "ready",
    error: null,
    data: bootstrap,
    load: vi.fn(),
    successVersion: 1,
    patchBootstrap: mockPatchBootstrap,
  }),
}));

vi.mock("@/lib/offline/notes/notes-hybrid-operations", () => ({
  createHybridNotesOperations: vi.fn(),
  getNotesSyncRunner: () => ({ flush: mockFlush }),
}));

vi.mock("@/lib/offline/notes/notes-offline-store", () => ({
  readNotesBootstrapFromCache: vi.fn(),
  listNoteIdsBlockingSyncToken: async () => new Set<string>(),
}));

vi.mock("@/lib/offline/notes/notes-inbound-sync", () => ({
  syncNotesInboundFromRest: (...args: unknown[]) => mockInbound(...args),
}));

vi.mock("@/lib/api/wgw/http", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/wgw/http")>("@/lib/api/wgw/http");
  return { ...actual, wgwLiveApiEnabled: () => mockLiveApiEnabled };
});

vi.mock("@/lib/offline/core/offline-wipe-resync", () => ({
  wipeResyncGate: () => ({ pending: async () => null, clear: async () => undefined }),
}));

vi.mock("@/lib/jmap-client", () => ({
  JmapClient: class {
    isConnected = false;
    connect() {
      return Promise.resolve();
    }
  },
  JmapNotesAdapter: class {
    initialize() {
      return mockInitialize();
    }
    setWipeResyncGate() {}
    resyncAfterCacheWipe() {
      return Promise.resolve(false);
    }
    startPolling(intervalMs: number) {
      mockStartPolling(intervalMs);
    }
    stopPolling() {
      mockStopPolling();
    }
    setWipeResyncGate() {}
    resyncAfterCacheWipe() {
      return Promise.resolve(false);
    }
  },
}));

const mockUploadBodies = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("./notes-pending-bodies", () => ({ uploadPendingNoteBodies: mockUploadBodies }));

vi.mock("@/lib/offline/notes/notes-bootstrap-sync", () => ({
  notifyNotesBootstrapUpdated: vi.fn(),
  subscribeNotesBootstrapUpdated: vi.fn(() => () => undefined),
}));

vi.mock("@/hooks/use-connectivity", () => ({
  useConnectivity: () => ({ online: mockOnline }),
  useOnReconnect: (callback: () => void) => {
    mockOnReconnect.mockImplementation(callback);
  },
}));

vi.mock("@/hooks/use-app-toast", () => ({
  useAppToast: () => ({
    show: mockShow,
    showError: mockShowError,
    showSuccess: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

describe("useNotesAPI", () => {
  beforeEach(async () => {
    mockOnline = true;
    mockLiveApiEnabled = false;
    mockInitialize.mockReset();
    mockStartPolling.mockReset();
    mockStopPolling.mockReset();
    mockInitialize.mockResolvedValue(undefined);
    mockPatchBootstrap.mockReset();
    mockLoadBootstrap.mockReset();
    mockFlush.mockReset();
    mockOnReconnect.mockReset();
    mockInbound.mockReset();
    mockShow.mockReset();
    mockShowError.mockReset();
    mockFlush.mockResolvedValue({ stateMismatches: [], bootstrap: null });
    mockLoadBootstrap.mockResolvedValue(bootstrap);
    mockInbound.mockResolvedValue({ changed: true, usedFullResync: false });
    const { readNotesBootstrapFromCache } = await import("@/lib/offline/notes/notes-offline-store");
    vi.mocked(readNotesBootstrapFromCache).mockResolvedValue(bootstrap);
    vi.useRealTimers();
  });

  it("refreshList pulls /changes into Dexie without a full bootstrap", async () => {
    const source: NotesApiSource = {
      loadBootstrap: mockLoadBootstrap,
      createOperations: () => undefined,
    };

    const { result } = renderHook(() => useNotesAPI(source));

    act(() => {
      result.current.refreshList();
    });

    expect(result.current.listLoading).toBe(false);
    expect(result.current.listRefreshing).toBe(true);

    await waitFor(() => {
      expect(result.current.listRefreshing).toBe(false);
    });

    expect(mockInbound).toHaveBeenCalled();
    expect(mockLoadBootstrap).not.toHaveBeenCalled();
    expect(mockPatchBootstrap).toHaveBeenCalled();
    expect(result.current.bootstrapRevision).toBe(1);
    expect(result.current.listLoading).toBe(false);
    expect(mockShow).toHaveBeenCalledWith(
      defaultNotesLabels.toastListUpdated,
      expect.objectContaining({ icon: expect.anything() }),
    );
    expect(mockShowError).not.toHaveBeenCalled();
  });

  it("refreshList shows an error toast when inbound refresh fails", async () => {
    mockInbound.mockRejectedValue(new Error("network"));
    const source: NotesApiSource = {
      loadBootstrap: mockLoadBootstrap,
      createOperations: () => undefined,
    };

    const { result } = renderHook(() => useNotesAPI(source));

    act(() => {
      result.current.refreshList();
    });

    await waitFor(() => {
      expect(result.current.listRefreshing).toBe(false);
    });

    expect(mockShow).not.toHaveBeenCalled();
    expect(mockShowError).toHaveBeenCalledWith(defaultNotesLabels.toastListRefreshFailed);
  });

  it("a message from another tab while offline re-reads the cache without a network call", async () => {
    const { subscribeNotesBootstrapUpdated } =
      await import("@/lib/offline/notes/notes-bootstrap-sync");
    let fromOtherTab: () => void = () => undefined;
    vi.mocked(subscribeNotesBootstrapUpdated).mockImplementation((_user, onUpdate) => {
      fromOtherTab = onUpdate;
      return () => undefined;
    });
    mockOnline = false;
    const source: NotesApiSource = {
      loadBootstrap: mockLoadBootstrap,
      createOperations: () => undefined,
    };
    const { result } = renderHook(() => useNotesAPI(source));

    act(() => fromOtherTab());

    await waitFor(() => expect(result.current.bootstrapRevision).toBe(1));
    expect(mockInbound).not.toHaveBeenCalled();
  });

  it("a message from another tab while the live inbound sync runs re-reads the cache without a network call (#2252)", async () => {
    const { subscribeNotesBootstrapUpdated } =
      await import("@/lib/offline/notes/notes-bootstrap-sync");
    let fromOtherTab: () => void = () => undefined;
    vi.mocked(subscribeNotesBootstrapUpdated).mockImplementation((_user, onUpdate) => {
      fromOtherTab = onUpdate;
      return () => undefined;
    });
    mockLiveApiEnabled = true;
    const source: NotesApiSource = {
      loadBootstrap: mockLoadBootstrap,
      createOperations: () => undefined,
    };
    const { result } = renderHook(() => useNotesAPI(source));
    // One tab pulls for the browser once the live adapter runs.
    await waitFor(() => expect(mockStartPolling).toHaveBeenCalled());

    act(() => fromOtherTab());

    await waitFor(() => expect(result.current.bootstrapRevision).toBe(1));
    expect(mockInbound).not.toHaveBeenCalled();
  });

  it("a message from another tab does not leave a failed refresh uncaught", async () => {
    const { subscribeNotesBootstrapUpdated } =
      await import("@/lib/offline/notes/notes-bootstrap-sync");
    let fromOtherTab: () => void = () => undefined;
    vi.mocked(subscribeNotesBootstrapUpdated).mockImplementation((_user, onUpdate) => {
      fromOtherTab = onUpdate;
      return () => undefined;
    });
    mockInbound.mockRejectedValue(new TypeError("Failed to fetch"));
    const source: NotesApiSource = {
      loadBootstrap: mockLoadBootstrap,
      createOperations: () => undefined,
    };
    const { result } = renderHook(() => useNotesAPI(source));

    act(() => fromOtherTab());

    // The shared cache is still re-read; Vitest fails the run on an uncaught rejection.
    await waitFor(() => expect(result.current.bootstrapRevision).toBe(1));
  });

  it("still re-reads the local cache when the server cannot be reached", async () => {
    // Another tab archived a note into the shared cache. This tab is offline:
    // the /changes call fails, but the list must still show the cached state.
    mockInbound.mockRejectedValue(new TypeError("Failed to fetch"));
    const source: NotesApiSource = {
      loadBootstrap: mockLoadBootstrap,
      createOperations: () => undefined,
    };

    const { result } = renderHook(() => useNotesAPI(source));

    act(() => {
      result.current.refreshList();
    });

    await waitFor(() => {
      expect(result.current.listRefreshing).toBe(false);
    });

    expect(mockPatchBootstrap).toHaveBeenCalled();
    expect(result.current.bootstrapRevision).toBe(1);
  });

  it("flushes the outbox, saves left note bodies, then inbound /changes, on reconnect", async () => {
    const source: NotesApiSource = {
      loadBootstrap: mockLoadBootstrap,
      createOperations: () => undefined,
    };

    renderHook(() => useNotesAPI(source));

    await act(async () => {
      mockOnReconnect();
    });

    const { notifyNotesBootstrapUpdated } =
      await import("@/lib/offline/notes/notes-bootstrap-sync");

    await waitFor(() => {
      expect(mockFlush).toHaveBeenCalledTimes(1);
      expect(mockUploadBodies).toHaveBeenCalledWith("demo@example.com");
      expect(mockInbound).toHaveBeenCalled();
      expect(mockLoadBootstrap).not.toHaveBeenCalled();
      expect(notifyNotesBootstrapUpdated).toHaveBeenCalledWith("demo@example.com");
    });
  });

  it("forwards sync conflicts reported during bootstrap flush", async () => {
    const onSyncConflict = vi.fn();
    const source: NotesApiSource = {
      loadBootstrap: mockLoadBootstrap,
      createOperations: () => undefined,
    };

    renderHook(() => useNotesAPI(source, { onSyncConflict }));

    const { reportNotesSyncConflicts } = await import("@/lib/offline/notes/notes-sync-conflicts");
    reportNotesSyncConflicts(["note-1"]);

    expect(onSyncConflict).toHaveBeenCalledWith(["note-1"]);
  });

  it("does not call fetchNotesVjournalBootstrap on the interval", async () => {
    vi.useFakeTimers();
    Object.defineProperty(document, "hidden", { configurable: true, value: false });

    const source: NotesApiSource = {
      loadBootstrap: mockLoadBootstrap,
      createOperations: () => undefined,
    };

    renderHook(() => useNotesAPI(source));

    expect(mockLoadBootstrap).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(mockLoadBootstrap).not.toHaveBeenCalled();
    expect(mockInbound).toHaveBeenCalled();
  });

  it("does not poll bootstrap while offline", async () => {
    vi.useFakeTimers();
    mockOnline = false;
    Object.defineProperty(document, "hidden", { configurable: true, value: false });

    const source: NotesApiSource = {
      loadBootstrap: mockLoadBootstrap,
      createOperations: () => undefined,
    };

    renderHook(() => useNotesAPI(source));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(mockLoadBootstrap).not.toHaveBeenCalled();
    expect(mockInbound).not.toHaveBeenCalled();
  });

  it("logs and starts the REST interval when live initialize rejects", async () => {
    mockLiveApiEnabled = true;
    mockInitialize.mockRejectedValueOnce(new Error("no notes capability"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.useFakeTimers();
    Object.defineProperty(document, "hidden", { configurable: true, value: false });

    const source: NotesApiSource = {
      loadBootstrap: mockLoadBootstrap,
      createOperations: () => undefined,
    };

    renderHook(() => useNotesAPI(source));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(warn).toHaveBeenCalledWith("[notes] live inbound sync unavailable", expect.any(Error));
    expect(mockStartPolling).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(mockInbound).toHaveBeenCalled();
    warn.mockRestore();
  });
});
