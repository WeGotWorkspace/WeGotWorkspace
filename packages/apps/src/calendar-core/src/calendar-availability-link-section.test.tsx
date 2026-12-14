import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockCalendarAvailabilityPublicLinkOperations } from "@/lib/api/mock/calendar-availability-public-link";
import type { CalendarAvailabilityPublicLinkOperations } from "@/lib/api/wgw/calendar-availability-public-link";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import { calendarAvailabilityLinkLabels as labels } from "@/calendar-core/src/calendar-availability-link-labels";
import { publicFeedLabels as feedLabels } from "@/calendar-core/src/calendar-public-feed-labels";
import { CalendarAvailabilityDialog } from "@/calendar-core/src/calendar-availability-dialog";
import { TooltipProvider } from "@/ui/tooltip";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const clipboard = vi.hoisted(() => ({ copy: vi.fn(async () => true) }));

vi.mock("@/hooks/use-app-toast", () => ({
  useAppToast: () => ({ showSuccess: toast.success, showError: toast.error }),
}));
vi.mock("@/share-ui/share-path-utils", () => ({ copyShareText: clipboard.copy }));

function setOnline(online: boolean): void {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => online });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

function renderSection(publicLinkOperations: CalendarAvailabilityPublicLinkOperations) {
  return render(
    <TooltipProvider>
      <CalendarAvailabilityDialog
        open
        onClose={() => {}}
        publicLinkOperations={publicLinkOperations}
      />
    </TooltipProvider>,
  );
}

const address = () => screen.getByRole<HTMLInputElement>("textbox", { name: feedLabels.address });
const toggle = () => screen.findByRole("switch", { name: feedLabels.title });

beforeEach(() => {
  setOnline(true);
  toast.success.mockClear();
  toast.error.mockClear();
  clipboard.copy.mockClear();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  setOnline(true);
});

describe("public availability link in the Edit availability dialog", () => {
  it("is off until turned on, with no address and no Busy only switch", async () => {
    renderSection(createMockCalendarAvailabilityPublicLinkOperations());
    expect((await toggle()).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("heading", { name: labels.dialogTitle })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: feedLabels.address })).toBeNull();
    expect(screen.queryByRole("switch", { name: feedLabels.busyOnly })).toBeNull();
  });

  it("turns on with the address and Busy only on", async () => {
    renderSection(createMockCalendarAvailabilityPublicLinkOperations());
    fireEvent.click(await toggle());

    await waitFor(() => expect(address().value).toMatch(/\/calendars\/availability\/feeds\/\w+$/));
    expect(address().readOnly).toBe(true);
    expect(
      screen.getByRole("switch", { name: feedLabels.busyOnly }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(toast.success).toHaveBeenCalledWith(labels.publicLinkOn);
  });

  it("turns Busy only off to follow the per-calendar choices, and back on", async () => {
    const operations = createMockCalendarAvailabilityPublicLinkOperations();
    const setFollowDetails = vi.spyOn(operations, "setFollowDetails");
    renderSection(operations);
    fireEvent.click(await toggle());
    const busyOnly = await screen.findByRole("switch", { name: feedLabels.busyOnly });
    const before = address().value;

    fireEvent.click(busyOnly);
    await waitFor(() => expect(busyOnly.getAttribute("aria-checked")).toBe("false"));
    expect(setFollowDetails).toHaveBeenLastCalledWith(true);
    expect((await operations.load()).followDetails).toBe(true);
    expect(address().value).toBe(before);

    fireEvent.click(busyOnly);
    await waitFor(() => expect(busyOnly.getAttribute("aria-checked")).toBe("true"));
    expect(setFollowDetails).toHaveBeenLastCalledWith(false);
  });

  it("copies the address", async () => {
    renderSection(
      createMockCalendarAvailabilityPublicLinkOperations({
        enabled: true,
        httpsUrl: "https://workspace.example/api/v1/calendars/availability/feeds/abc",
        webcalUrl: "webcal://workspace.example/api/v1/calendars/availability/feeds/abc",
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: feedLabels.copy }));

    await waitFor(() =>
      expect(clipboard.copy).toHaveBeenCalledWith(
        "https://workspace.example/api/v1/calendars/availability/feeds/abc",
      ),
    );
    expect(toast.success).toHaveBeenCalledWith(labels.publicLinkCopied);
  });

  it("asks before turning off, and Cancel leaves the link as it was", async () => {
    const operations = createMockCalendarAvailabilityPublicLinkOperations();
    const turnOff = vi.spyOn(operations, "turnOff");
    renderSection(operations);
    fireEvent.click(await toggle());
    await waitFor(() => address());
    const before = address().value;

    fireEvent.click(screen.getByRole("switch", { name: feedLabels.title }));
    expect(await screen.findByText(feedLabels.stopTitle)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: feedLabels.cancel }));

    await waitFor(() => expect(screen.queryByText(feedLabels.stopTitle)).toBeNull());
    expect(turnOff).not.toHaveBeenCalled();
    expect(address().value).toBe(before);
  });

  it("turns off after confirming and hides the address", async () => {
    const operations = createMockCalendarAvailabilityPublicLinkOperations();
    renderSection(operations);
    fireEvent.click(await toggle());
    await waitFor(() => address());

    fireEvent.click(screen.getByRole("switch", { name: feedLabels.title }));
    fireEvent.click(await screen.findByRole("button", { name: feedLabels.stopConfirm }));

    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: feedLabels.address })).toBeNull(),
    );
    expect(await operations.load()).toEqual({ enabled: false });
    expect(toast.success).toHaveBeenLastCalledWith(labels.publicLinkOff);
  });

  it("makes a new link after confirming; the address changes", async () => {
    renderSection(createMockCalendarAvailabilityPublicLinkOperations());
    fireEvent.click(await toggle());
    await waitFor(() => address());
    const before = address().value;

    fireEvent.click(screen.getByRole("button", { name: feedLabels.regenerate }));
    expect(await screen.findByText(feedLabels.regenerateTitle)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: feedLabels.regenerate }));

    await waitFor(() => expect(address().value).not.toBe(before));
    expect(toast.success).toHaveBeenLastCalledWith(labels.publicLinkRegenerated);
  });

  it("keeps the address when the regenerate confirm is cancelled", async () => {
    const operations = createMockCalendarAvailabilityPublicLinkOperations();
    const regenerate = vi.spyOn(operations, "regenerate");
    renderSection(operations);
    fireEvent.click(await toggle());
    await waitFor(() => address());
    const before = address().value;

    fireEvent.click(screen.getByRole("button", { name: feedLabels.regenerate }));
    expect(await screen.findByText(feedLabels.regenerateDescription)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: feedLabels.cancel }));

    await waitFor(() => expect(screen.queryByText(feedLabels.regenerateTitle)).toBeNull());
    expect(regenerate).not.toHaveBeenCalled();
    expect(address().value).toBe(before);
  });

  it("starts no read while a new link is in flight, so the old address never comes back", async () => {
    const link = (id: string) => ({
      enabled: true,
      httpsUrl: `https://workspace.example/api/v1/calendars/availability/feeds/${id}`,
      webcalUrl: `webcal://workspace.example/api/v1/calendars/availability/feeds/${id}`,
    });
    const operations = createMockCalendarAvailabilityPublicLinkOperations(link("old"));
    let finish: (value: ReturnType<typeof link>) => void = () => {};
    vi.spyOn(operations, "regenerate").mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const load = vi.spyOn(operations, "load");
    renderSection(operations);
    await waitFor(() => expect(address().value).toBe(link("old").httpsUrl));

    fireEvent.click(screen.getByRole("button", { name: feedLabels.regenerate }));
    fireEvent.click(await screen.findByRole("button", { name: feedLabels.regenerate }));
    const reads = load.mock.calls.length;
    fireEvent.focus(window);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(load.mock.calls.length).toBe(reads);

    finish(link("new"));
    await waitFor(() => expect(address().value).toBe(link("new").httpsUrl));
    expect(load.mock.calls.length).toBe(reads);
  });

  it("shows an error toast and keeps the state when the server refuses", async () => {
    const operations = createMockCalendarAvailabilityPublicLinkOperations();
    vi.spyOn(operations, "turnOn").mockRejectedValue(new WgwRequestError("boom", 500));
    renderSection(operations);
    fireEvent.click(await toggle());

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(labels.publicLinkSaveError));
    expect((await toggle()).getAttribute("aria-checked")).toBe("false");
  });

  it("reads nothing offline: the dialog says it needs a connection", async () => {
    setOnline(false);
    const operations = createMockCalendarAvailabilityPublicLinkOperations();
    const load = vi.spyOn(operations, "load");
    renderSection(operations);

    expect(await screen.findByText(labels.publicLinkOffline)).toBeTruthy();
    expect(screen.queryByRole("switch", { name: feedLabels.title })).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });

  it("says it needs a connection when the connection drops after the dialog loaded", async () => {
    const operations = createMockCalendarAvailabilityPublicLinkOperations();
    renderSection(operations);
    const link = await toggle();
    setOnline(false);
    fireEvent.click(link);

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(labels.publicLinkSaveOffline));
    expect(await operations.load()).toEqual({ enabled: false });
  });

  it("offers a retry when the link cannot be read", async () => {
    const operations = createMockCalendarAvailabilityPublicLinkOperations();
    vi.spyOn(operations, "load").mockRejectedValueOnce(new WgwRequestError("down", 500));
    renderSection(operations);

    expect(await screen.findByText(labels.publicLinkLoadError)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: labels.retry }));
    expect(await toggle()).toBeTruthy();
  });
});
