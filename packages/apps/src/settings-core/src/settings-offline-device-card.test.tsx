/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/ui/tooltip";
import { AutosaveStatusProvider, AutosaveStatusTag } from "@/ui/autosave-status";
import { readOfflineDeviceContentSettings } from "@/lib/offline/core/offline-device-settings";

const mocks = vi.hoisted(() => ({
  answer: vi.fn(),
  changeStorageMode: vi.fn(async (_app: string, _mode: string) => ({ ok: true }) as const),
}));

vi.mock("@/lib/offline/core/device-profile-question", () => ({
  useDeviceProfileQuestion: () => ({ answer: mocks.answer }),
}));
vi.mock("@/lib/offline/core/storage-mode-change", () => ({
  changeStorageMode: mocks.changeStorageMode,
}));

import {
  readStoragePolicyState,
  setBodySyncBudget,
  setDeviceProfile,
  setStorageMode,
  storagePolicy,
} from "@/lib/offline/core/storage-policy";
import { SettingsOfflineDeviceCard } from "@/settings-core/src/settings-offline-device-card";

function renderCard() {
  return render(
    <TooltipProvider>
      <AutosaveStatusProvider>
        <AutosaveStatusTag />
        <SettingsOfflineDeviceCard />
      </AutosaveStatusProvider>
    </TooltipProvider>,
  );
}

async function choose(control: string, option: string) {
  fireEvent.click(screen.getByRole("combobox", { name: control }));
  fireEvent.click(await screen.findByRole("option", { name: option }));
}

const expectSavingThenSaved = async () => {
  expect(await screen.findByText("Saving")).toBeTruthy();
  expect(await screen.findByText("Saved", {}, { timeout: 3000 })).toBeTruthy();
};

describe("SettingsOfflineDeviceCard", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    localStorage.clear();
    mocks.answer.mockReset();
    mocks.changeStorageMode.mockClear();
  });
  afterEach(cleanup);

  it("offers only the device choice and the Drive size on an own device", () => {
    setDeviceProfile("own");
    renderCard();
    expect(screen.getByRole("combobox", { name: "Device" }).textContent).toBe("My own device");
    expect(screen.getByRole("combobox", { name: "Maximum file size" }).textContent).toBe("8 MB");
    expect(screen.getAllByRole("combobox")).toHaveLength(2);
    expect(screen.queryByText(/Keep recent|Keep everything|Keep nothing/)).toBeNull();
  });

  it("shows one line and no other choice on a shared device", () => {
    setDeviceProfile("shared");
    renderCard();
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
    expect(screen.getByText(/Nothing is saved on this device/)).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Maximum file size" })).toBeNull();
  });

  it("shows the device question as not set until it is answered", () => {
    renderCard();
    expect(screen.getByText("Not set")).toBeTruthy();
  });

  it("shows Saving then Saved for the device choice", async () => {
    setDeviceProfile("shared");
    renderCard();
    await choose("Device", "My own device");
    await expectSavingThenSaved();
  });

  it("shows Saving then Saved for the maximum file size, and stores it for Drive and Docs", async () => {
    setDeviceProfile("own");
    renderCard();
    await choose("Maximum file size", "16 MB");
    await expectSavingThenSaved();
    expect(readOfflineDeviceContentSettings("drive").maxFileSizeBytes).toBe(16 * 1024 * 1024);
    expect(readOfflineDeviceContentSettings("docs").maxFileSizeBytes).toBe(16 * 1024 * 1024);
  });

  it("moves to My own device only after every app on off was raised", async () => {
    setDeviceProfile("shared");
    renderCard();
    await choose("Device", "My own device");
    await waitFor(() => expect(mocks.changeStorageMode).toHaveBeenCalledWith("notes", "full"));
    await waitFor(() => expect(readStoragePolicyState().profile).toBe("own"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("copies an app already on full when leaving a shared device, with it off until then", async () => {
    setDeviceProfile("shared");
    setStorageMode("notes", "full");
    const seen: Array<[string, string, string]> = [];
    mocks.changeStorageMode.mockImplementation(async (app: string, mode: string) => {
      seen.push([app, mode, `${readStoragePolicyState().profile}/${storagePolicy("notes").mode}`]);
      return { ok: true } as const;
    });
    renderCard();
    await choose("Device", "My own device");
    await waitFor(() => expect(seen.some(([app]) => app === "notes")).toBe(true));
    expect(seen.find(([app]) => app === "notes")).toEqual(["notes", "full", "own/off"]);
    mocks.changeStorageMode.mockImplementation(async () => ({ ok: true }) as const);
  });

  it("asks with the exact counts before an own device becomes shared, and changes nothing before the yes", async () => {
    setDeviceProfile("own");
    mocks.answer.mockResolvedValueOnce({
      status: "needs-confirm",
      plan: { unsent: 2, inMemory: 0, queuedUploads: 3, needsDialog: true },
    });
    mocks.answer.mockResolvedValueOnce({ status: "done" });
    renderCard();
    await choose("Device", "Shared device");
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("2 unsent changes");
    expect(dialog.textContent).toContain("3 files still waiting to upload");
    expect(mocks.answer).toHaveBeenCalledTimes(1);
    expect(mocks.answer).toHaveBeenLastCalledWith("shared");
    fireEvent.click(screen.getByRole("button", { name: "Make it shared" }));
    await waitFor(() => expect(mocks.answer).toHaveBeenCalledTimes(2));
    expect(mocks.answer).toHaveBeenLastCalledWith("shared", { confirmed: true });
    await expectSavingThenSaved();
  });

  it("makes the device shared at once when nothing would be lost", async () => {
    setDeviceProfile("own");
    mocks.answer.mockResolvedValueOnce({ status: "done" });
    renderCard();
    await choose("Device", "Shared device");
    await waitFor(() => expect(mocks.answer).toHaveBeenCalledWith("shared"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("keeps an own device when the person cancels the question", async () => {
    setDeviceProfile("own");
    mocks.answer.mockResolvedValueOnce({
      status: "needs-confirm",
      plan: { unsent: 1, inMemory: 0, queuedUploads: 0, needsDialog: true },
    });
    renderCard();
    await choose("Device", "Shared device");
    await screen.findByRole("alertdialog");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mocks.answer).toHaveBeenCalledTimes(1);
    expect(readStoragePolicyState().profile).toBe("own");
  });

  it("keeps the profile shared when the first copy fails, and can retry", async () => {
    setDeviceProfile("shared");
    mocks.changeStorageMode.mockResolvedValueOnce({ ok: false } as never);
    renderCard();
    await choose("Device", "My own device");
    await waitFor(() => expect(mocks.changeStorageMode).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(readStoragePolicyState().profile).toBe("shared"));
    expect(screen.queryByText("Saved")).toBeNull();
  });

  it("keeps the profile own when a later copy fails, and Try again raises that app", async () => {
    setDeviceProfile("shared");
    mocks.changeStorageMode.mockResolvedValueOnce({ ok: true } as const);
    mocks.changeStorageMode.mockResolvedValueOnce({ ok: false } as never);
    renderCard();
    await choose("Device", "My own device");
    await waitFor(() => expect(mocks.changeStorageMode).toHaveBeenCalledTimes(2));
    const failed = mocks.changeStorageMode.mock.calls[1][0];
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(readStoragePolicyState().profile).toBe("own");
    expect(storagePolicy(failed as never).mode).toBe("off");
    mocks.changeStorageMode.mockClear();
    fireEvent.click(retry);
    await waitFor(() => expect(mocks.changeStorageMode).toHaveBeenCalledWith(failed, "full"));
    expect(readStoragePolicyState().profile).toBe("own");
  });

  it("does not show a size while automatic saving is off, and picking 8 MB turns it on", async () => {
    setDeviceProfile("own");
    setBodySyncBudget("drive", { autoBodySync: false });
    renderCard();
    expect(screen.getByRole("combobox", { name: "Maximum file size" }).textContent).not.toBe(
      "8 MB",
    );
    await choose("Maximum file size", "8 MB");
    await waitFor(() =>
      expect(readOfflineDeviceContentSettings("drive").contentSyncEnabled).toBe(true),
    );
  });
});
