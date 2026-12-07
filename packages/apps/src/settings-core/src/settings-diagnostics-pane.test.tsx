import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ErrorDiagnosticEntry } from "@/lib/diagnostics/error-diagnostics-store";
import { SettingsDiagnosticsPane } from "@/settings-core/src/settings-diagnostics-pane";

const showSuccess = vi.fn();
vi.mock("@/hooks/use-app-toast", () => ({
  useAppToast: () => ({ showSuccess, showError: vi.fn(), show: vi.fn(), dismiss: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  showSuccess.mockClear();
});

const entry: ErrorDiagnosticEntry = {
  id: 1,
  time: "2026-11-16T10:42:00.000Z",
  source: "error",
  name: "TypeError",
  message: "items.map is not a function",
  stack: "TypeError: items.map is not a function\n    at List (/assets/drive-abc.js:10:5)",
  app: "drive",
  route: "/drive/folder",
  build: "0.1.124",
  userAgent: "test-agent",
  count: 1,
};

describe("SettingsDiagnosticsPane", () => {
  it("shows an empty state, and still copies the live-update tier health", async () => {
    const copyText = vi.fn(async (_text: string) => true);
    const now = new Date("2026-11-16T10:45:00.000Z");
    render(
      <SettingsDiagnosticsPane
        load={async () => []}
        copyText={copyText}
        now={() => now}
        readTierHealth={(at) => ({
          at,
          tabVisible: true,
          leading: true,
          tiers: [
            {
              tier: 1,
              name: "Doorbell (push stream)",
              healthy: false,
              state: "down",
              counters: {},
            },
          ],
        })}
      />,
    );

    expect(await screen.findByText("No errors recorded on this device.")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Copy diagnostics" }));

    await waitFor(() => expect(copyText).toHaveBeenCalledOnce());
    const copied = copyText.mock.calls[0]?.[0] ?? "";
    expect(copied).toContain("Errors: none recorded on this device");
    expect(copied).toContain("Live updates: tab visible, holds the push stream");
    expect(copied).toContain("Tier 1 Doorbell (push stream): UNHEALTHY, down");
  });

  it("says the log could not be read, and still copies the live-update block", async () => {
    const copyText = vi.fn(async (_text: string) => true);
    render(
      <SettingsDiagnosticsPane
        load={async () => {
          throw new Error("idb down");
        }}
        copyText={copyText}
        now={() => new Date("2026-11-16T10:45:00.000Z")}
        readTierHealth={(at) => ({ at, tabVisible: true, leading: true, tiers: [] })}
      />,
    );

    expect(await screen.findByText("Could not read the errors kept on this device.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy diagnostics" }));

    await waitFor(() => expect(copyText).toHaveBeenCalledOnce());
    const copied = copyText.mock.calls[0]?.[0] ?? "";
    expect(copied).toContain("Could not read the errors kept on this device.");
    expect(copied).not.toContain("none recorded");
    expect(copied).toContain("Live updates: tab visible, holds the push stream");
  });

  it("copies the recorded errors as plain text and shows what was copied", async () => {
    const copyText = vi.fn(async (_text: string) => true);
    render(
      <SettingsDiagnosticsPane
        load={async () => [entry]}
        copyText={copyText}
        now={() => new Date("2026-11-16T10:45:00.000Z")}
      />,
    );

    expect(await screen.findByText(/^1 error kept on this device/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy diagnostics" }));

    await waitFor(() => expect(copyText).toHaveBeenCalledOnce());
    const copied = copyText.mock.calls[0]?.[0] ?? "";
    expect(copied).toContain("WeGotWorkspace diagnostics");
    expect(copied).toContain("Copied: 2026-11-16T10:45:00.000Z");
    expect(copied).toContain("Message: TypeError: items.map is not a function");
    expect(showSuccess).toHaveBeenCalledWith("Diagnostics copied");
    const preview = screen.getByRole("textbox", { name: "Diagnostics text" });
    expect((preview as HTMLTextAreaElement).value).toBe(copied);
  });

  it("selects the text and says so inline when the browser blocks copying", async () => {
    render(<SettingsDiagnosticsPane load={async () => [entry]} copyText={async () => false} />);

    fireEvent.click(await screen.findByRole("button", { name: "Copy diagnostics" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("This browser blocked copying");
    expect(showSuccess).not.toHaveBeenCalled();
    const preview = screen.getByRole("textbox", {
      name: "Diagnostics text",
    }) as HTMLTextAreaElement;
    expect(document.activeElement).toBe(preview);
    expect(preview.selectionEnd - preview.selectionStart).toBe(preview.value.length);
  });
});
