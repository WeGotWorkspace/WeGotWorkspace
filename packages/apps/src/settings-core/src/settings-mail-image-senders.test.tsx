/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mailPrefsLabels as T } from "@/lib/mail-prefs";
import { createMailImageSendersStore } from "@/lib/mail/mail-image-senders";
import { SettingsMailImageSendersDialog } from "@/settings-core/src/settings-mail-image-senders";
import { TooltipProvider } from "@/ui/tooltip";

const connectivity = vi.hoisted(() => ({ online: true }));
vi.mock("@/hooks/use-connectivity", () => ({ useConnectivity: () => connectivity }));

function setup() {
  const transport = {
    list: vi.fn(async () => [
      { id: "1", address: "news@shop.example" },
      { id: "2", address: "team@club.example" },
    ]),
    add: vi.fn(),
    remove: vi.fn(async () => {}),
  };
  const store = createMailImageSendersStore(transport);
  render(
    <TooltipProvider>
      <SettingsMailImageSendersDialog open onOpenChange={() => {}} store={store} />
    </TooltipProvider>,
  );
  return { transport, store };
}

afterEach(() => {
  cleanup();
  connectivity.online = true;
});

describe("SettingsMailImageSendersDialog", () => {
  it("lists the senders and removes one by id", async () => {
    const { transport } = setup();
    const remove = await screen.findByRole("button", {
      name: T.imageSendersRemove("news@shop.example"),
    });
    expect(screen.getByText("team@club.example")).toBeTruthy();
    await act(async () => {
      fireEvent.click(remove);
    });
    expect(transport.remove).toHaveBeenCalledWith("1");
    expect(screen.queryByText("news@shop.example")).toBeNull();
    expect(transport.list).toHaveBeenCalledTimes(1);
  });

  it("offline: the list shows, removing is disabled and the row says why", async () => {
    connectivity.online = false;
    setup();
    const remove = (await screen.findByRole("button", {
      name: T.imageSendersRemove("news@shop.example"),
    })) as HTMLButtonElement;
    expect(remove.disabled).toBe(true);
    expect(screen.getByText(T.imageSendersOffline)).toBeTruthy();
  });

  it("says so when the list is empty", async () => {
    const store = createMailImageSendersStore({
      list: async () => [],
      add: vi.fn(),
      remove: vi.fn(),
    });
    render(<SettingsMailImageSendersDialog open onOpenChange={() => {}} store={store} />);
    expect(await screen.findByText(T.imageSendersEmpty)).toBeTruthy();
  });
});
