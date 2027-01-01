import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/ui/tooltip";
import { AdminStoragePane } from "@/admin-core/src/admin-storage-pane";
import { MOCK_ADMIN_STORAGE } from "@/admin-core/src/admin-mock-operations";
import { mapWgwStorageToUI } from "@/lib/api/wgw/admin-map";

function renderPane(ui: ReactElement) {
  return render(<TooltipProvider>{ui}</TooltipProvider>);
}

afterEach(cleanup);

describe("AdminStoragePane", () => {
  it("shows the room left only when asked, and never guesses on shared hosting", () => {
    const { unmount } = renderPane(<AdminStoragePane storage={MOCK_ADMIN_STORAGE} />);
    expect(screen.queryByText(/available/)).toBeNull();
    unmount();
    renderPane(<AdminStoragePane storage={MOCK_ADMIN_STORAGE} showCapacity />);
    expect(screen.getByText(/of 15.0 GB available/)).toBeTruthy();
  });

  it("reads the numbers from the server and lists every kind", async () => {
    const fetchStorage = vi.fn().mockResolvedValue(MOCK_ADMIN_STORAGE);
    renderPane(<AdminStoragePane operations={{ fetchStorage }} />);
    expect(screen.getByText("Reading storage")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("1,204")).toBeTruthy());
    expect(screen.getAllByText("Spreadsheets").length).toBeGreaterThan(0);
    expect(fetchStorage).toHaveBeenCalledTimes(1);
  });

  it("says so when the server does not answer", async () => {
    const fetchStorage = vi.fn().mockRejectedValue(new Error("down"));
    renderPane(<AdminStoragePane operations={{ fetchStorage }} />);
    await waitFor(() => expect(screen.getByText("Could not read storage")).toBeTruthy());
  });

  it("keeps the last numbers and flags a failed refresh", async () => {
    const fetchStorage = vi
      .fn()
      .mockResolvedValueOnce(MOCK_ADMIN_STORAGE)
      .mockRejectedValueOnce(new Error("down"));
    renderPane(<AdminStoragePane operations={{ fetchStorage }} />);
    await waitFor(() => expect(screen.getByText("4.2")).toBeTruthy());
    fireEvent.click(screen.getByLabelText("Refresh storage"));
    await waitFor(() => expect(screen.getByText("Could not read storage")).toBeTruthy());
    expect(screen.getByText("4.2")).toBeTruthy();
  });

  it("keeps a fixed kind order and fills kinds the server left out", () => {
    const mapped = mapWgwStorageToUI({
      usedBytes: 5,
      fileCount: 1,
      diskFreeBytes: null,
      kinds: [{ kind: "other", fileCount: 1, bytes: 5 }],
    });
    expect(mapped.kinds.map((row) => row.kind)).toEqual([
      "images",
      "video",
      "documents",
      "spreadsheets",
      "other",
    ]);
    expect(mapped.kinds[0]).toEqual({ kind: "images", fileCount: 0, bytes: 0 });
  });
});
