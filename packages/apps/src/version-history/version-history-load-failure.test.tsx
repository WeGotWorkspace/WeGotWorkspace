import { act, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useVersionHistoryHost } from "./use-version-history-host";
import { useVersionRestoreToasts } from "./use-version-restore-toasts";

const toast = vi.hoisted(() => ({
  show: vi.fn(),
  showError: vi.fn(),
  showSuccess: vi.fn(),
  dismiss: vi.fn(),
}));
vi.mock("@/hooks/use-app-toast", () => ({ useAppToast: () => toast }));
vi.mock("@/lib/diagnostics/error-diagnostics-recorder", () => ({
  recordUnexpectedError: vi.fn(),
}));
// The files are gone from the server: a deploy since this page loaded.
vi.mock("./version-history-lazy-host", () => {
  throw new Error("Failed to fetch dynamically imported module");
});
vi.mock("./version-history-labels", () => {
  throw new Error("Failed to fetch dynamically imported module");
});

function Editor() {
  const [open, setOpen] = useState(false);
  const { panel, view } = useVersionHistoryHost({
    nodeId: "node",
    path: "/a.md",
    open,
    onClose: () => setOpen(false),
    dialogSurfaceClassName: "",
  });
  return (
    <>
      <button type="button" aria-pressed={open} onClick={() => setOpen(true)}>
        Clock
      </button>
      <p>The document</p>
      {view}
      {panel}
    </>
  );
}

describe("version history code that does not download", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it("keeps the document, closes history and says so on every try", async () => {
    render(<Editor />);
    const clock = screen.getByRole("button", { name: "Clock" });
    for (const times of [1, 2]) {
      act(() => clock.click());
      await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(times));
      expect(screen.queryByText("The document")).not.toBeNull();
      expect(clock.getAttribute("aria-pressed")).toBe("false");
    }
  });

  it("still shows a restore notice, once", async () => {
    const dismiss = vi.fn();
    const onView = vi.fn();
    const notices = {
      live: [{ by: "bob", versionId: "01JF000000000000000000000" }],
      whileAway: [],
      dismiss,
    } as unknown as Parameters<typeof useVersionRestoreToasts>[0];
    const nameFor = (name: string) => name;
    function Notices() {
      useVersionRestoreToasts(notices, { nameFor, onView });
      return null;
    }
    render(<Notices />);
    await waitFor(() => expect(dismiss).toHaveBeenCalledTimes(1));
    expect(toast.show).toHaveBeenCalledTimes(1);
    expect(toast.show.mock.calls[0]?.[1]).toMatchObject({ onRetry: onView });
  });
});
