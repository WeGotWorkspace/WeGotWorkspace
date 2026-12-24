/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/ui/tooltip";
import { AutosaveStatusProvider, AutosaveStatusTag } from "@/ui/autosave-status";
import { readOfflineDeviceContentSettings } from "@/lib/offline/core/offline-device-settings";

const mocks = vi.hoisted(() => ({
  answer: vi.fn(),
  changeStorageMode: vi.fn(async (_app: string, _mode: string) => ({ ok: true }) as const),
  plan: vi.fn(),
  showSuccess: vi.fn(),
  showError: vi.fn(),
}));

vi.mock("@/hooks/use-app-toast", () => ({
  useAppToast: () => ({ showSuccess: mocks.showSuccess, showError: mocks.showError }),
}));
vi.mock("@/lib/offline/core/shared-sign-out-plan", () => ({
  computeSharedSignOutPlan: mocks.plan,
}));

vi.mock("@/lib/offline/core/device-profile-question", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/offline/core/device-profile-question")>()),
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
    mocks.changeStorageMode.mockImplementation(async () => ({ ok: true }) as const);
    mocks.showSuccess.mockClear();
    mocks.showError.mockClear();
    mocks.plan.mockReset();
    mocks.plan.mockResolvedValue({ unsent: 0, inMemory: 0, queuedUploads: 0, needsDialog: false });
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

  it("shows Saving then Saved for the maximum file size, and stores it for Drive and Docs", async () => {
    setDeviceProfile("own");
    renderCard();
    await choose("Maximum file size", "16 MB");
    await expectSavingThenSaved();
    expect(readOfflineDeviceContentSettings("drive").maxFileSizeBytes).toBe(16 * 1024 * 1024);
    expect(readOfflineDeviceContentSettings("docs").maxFileSizeBytes).toBe(16 * 1024 * 1024);
  });

  it("asks before a shared device becomes an own device, and Cancel changes nothing", async () => {
    setDeviceProfile("shared");
    renderCard();
    await choose("Device", "My own device");
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("save their data on this device");
    expect(dialog.textContent).toContain("Offline copies of your apps will be downloaded");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.changeStorageMode).not.toHaveBeenCalled();
    expect(readStoragePolicyState().profile).toBe("shared");
    expect(screen.queryByText("Saving")).toBeNull();
    expect(mocks.showSuccess).not.toHaveBeenCalled();
  });

  it("after the yes, shared to own shows Saving then Saved, raises every app and toasts", async () => {
    setDeviceProfile("shared");
    renderCard();
    await choose("Device", "My own device");
    fireEvent.click(await screen.findByRole("button", { name: "Make it my own" }));
    await expectSavingThenSaved();
    await waitFor(() => expect(mocks.changeStorageMode).toHaveBeenCalledWith("notes", "full"));
    await waitFor(() => expect(readStoragePolicyState().profile).toBe("own"));
    await waitFor(() => expect(mocks.showSuccess).toHaveBeenCalledTimes(1));
    expect(mocks.showSuccess.mock.calls[0][0]).toContain("now your own device");
  });

  it("turns automatic file saving back on when a shared device becomes my own device", async () => {
    setDeviceProfile("shared");
    setBodySyncBudget("drive", { autoBodySync: false });
    setBodySyncBudget("docs", { autoBodySync: false });
    renderCard();
    await choose("Device", "My own device");
    expect(storagePolicy("drive").budget?.autoBodySync).toBe(false);
    fireEvent.click(await screen.findByRole("button", { name: "Make it my own" }));
    await waitFor(() => expect(storagePolicy("drive").budget?.autoBodySync).toBe(true));
    expect(storagePolicy("docs").budget?.autoBodySync).toBe(true);
    expect(readStoragePolicyState().profile).toBe("own");
    await waitFor(() => expect(mocks.showSuccess).toHaveBeenCalledTimes(1));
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
    fireEvent.click(await screen.findByRole("button", { name: "Make it my own" }));
    await waitFor(() => expect(seen.some(([app]) => app === "notes")).toBe(true));
    expect(seen.find(([app]) => app === "notes")).toEqual(["notes", "full", "own/off"]);
    await waitFor(() => expect(mocks.showSuccess).toHaveBeenCalledTimes(1));
  });

  it("asks with the exact counts before an own device becomes shared, and changes nothing before the yes", async () => {
    setDeviceProfile("own");
    mocks.plan.mockResolvedValue({ unsent: 2, inMemory: 0, queuedUploads: 3, needsDialog: true });
    mocks.answer.mockResolvedValue({ status: "saved" });
    renderCard();
    await choose("Device", "Shared device");
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("files and data saved on this device will be deleted");
    expect(dialog.textContent).toContain("2 unsent changes");
    expect(dialog.textContent).toContain("3 files still waiting to upload");
    expect(mocks.answer).not.toHaveBeenCalled();
    expect(screen.queryByText("Saving")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Make it shared" }));
    await expectSavingThenSaved();
    expect(mocks.answer).toHaveBeenCalledOnce();
    expect(mocks.answer).toHaveBeenLastCalledWith("shared", { confirmed: true });
    await waitFor(() => expect(mocks.showSuccess).toHaveBeenCalledTimes(1));
    expect(mocks.showSuccess.mock.calls[0][0]).toContain("now a shared device");
  });

  it("asks before an unanswered device becomes shared when changes would be lost", async () => {
    mocks.plan.mockResolvedValue({ unsent: 1, inMemory: 0, queuedUploads: 0, needsDialog: true });
    mocks.answer.mockResolvedValue({ status: "saved" });
    renderCard();
    await choose("Device", "Shared device");
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("1 unsent change");
    expect(mocks.answer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Make it shared" }));
    await waitFor(() => expect(mocks.answer).toHaveBeenCalledWith("shared", { confirmed: true }));
    // The save keeps Saving visible for a moment and toasts after it; wait for that here, or the
    // late toast lands in a later test (seen in CI under shard load).
    await waitFor(() => expect(mocks.showSuccess).toHaveBeenCalledTimes(1), { timeout: 3000 });
  });

  it("asks even when nothing would be lost, without counts", async () => {
    setDeviceProfile("own");
    mocks.answer.mockResolvedValue({ status: "saved" });
    renderCard();
    await choose("Device", "Shared device");
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("files and data saved on this device will be deleted");
    expect(dialog.textContent).not.toContain("unsent");
    expect(mocks.answer).not.toHaveBeenCalled();
  });

  it("keeps an own device, with no tag and no toast, when the person cancels", async () => {
    setDeviceProfile("own");
    mocks.plan.mockResolvedValue({ unsent: 1, inMemory: 0, queuedUploads: 0, needsDialog: true });
    renderCard();
    await choose("Device", "Shared device");
    await screen.findByRole("alertdialog");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.answer).not.toHaveBeenCalled();
    expect(readStoragePolicyState().profile).toBe("own");
    expect(screen.queryByText("Saving")).toBeNull();
    expect(mocks.showSuccess).not.toHaveBeenCalled();
  });

  it("shows Saving then Saved after a change to every control in the pane", async () => {
    // Own device: the size control and the device choice (confirmed). A control added later
    // without the tag fails here; add it to this list.
    setDeviceProfile("own");
    mocks.plan.mockResolvedValue({ unsent: 0, inMemory: 0, queuedUploads: 0, needsDialog: false });
    mocks.answer.mockImplementation(async () => {
      setDeviceProfile("shared");
      return { status: "saved" } as const;
    });
    renderCard();
    const changes: Array<() => Promise<void>> = [
      () => choose("Maximum file size", "16 MB"),
      async () => {
        await choose("Device", "Shared device");
        fireEvent.click(await screen.findByRole("button", { name: "Make it shared" }));
      },
    ];
    const controls = screen.getAllByRole("combobox");
    expect(controls).toHaveLength(changes.length);
    for (const change of changes) {
      cleanup();
      renderCard();
      await change();
      await expectSavingThenSaved();
      setDeviceProfile("own");
    }
  });

  it("keeps the profile shared when the first copy fails, and can retry", async () => {
    setDeviceProfile("shared");
    mocks.changeStorageMode.mockResolvedValueOnce({ ok: false } as never);
    renderCard();
    await choose("Device", "My own device");
    fireEvent.click(await screen.findByRole("button", { name: "Make it my own" }));
    await waitFor(() => expect(mocks.changeStorageMode).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(readStoragePolicyState().profile).toBe("shared"));
    expect(screen.queryByText("Saved")).toBeNull();
    await waitFor(() => expect(mocks.showError).toHaveBeenCalledTimes(1));
  });

  it("keeps the profile own when a later copy fails, and Try again raises that app", async () => {
    setDeviceProfile("shared");
    mocks.changeStorageMode.mockResolvedValueOnce({ ok: true } as const);
    mocks.changeStorageMode.mockResolvedValueOnce({ ok: false } as never);
    renderCard();
    await choose("Device", "My own device");
    fireEvent.click(await screen.findByRole("button", { name: "Make it my own" }));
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
