import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const refreshCachedContacts = vi.fn();
const useContactsLiveInbound = vi.fn();

vi.mock("@/lib/offline/contacts/contacts-hybrid-operations", () => ({
  refreshCachedContacts: (...args: unknown[]) => refreshCachedContacts(...args),
}));
vi.mock("@/lib/offline/contacts/use-contacts-live-inbound", () => ({
  useContactsLiveInbound: (...args: unknown[]) => useContactsLiveInbound(...args),
}));

const { default: ContactsLiveSync } = await import("@/lib/offline/contacts/contacts-live-sync");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ContactsLiveSync", () => {
  it("catches the cache up once, then re-reads it, and runs the live sync", async () => {
    refreshCachedContacts.mockResolvedValue(undefined);
    const patchFromCache = vi.fn().mockResolvedValue(undefined);
    render(<ContactsLiveSync username="alice" enabled patchFromCache={patchFromCache} />);
    await waitFor(() => expect(patchFromCache).toHaveBeenCalledTimes(1));
    expect(refreshCachedContacts).toHaveBeenCalledWith("alice");
    expect(useContactsLiveInbound).toHaveBeenCalledWith({
      username: "alice",
      enabled: true,
      patchFromCache,
    });
  });

  it("does not catch up while disabled", () => {
    render(<ContactsLiveSync username="alice" enabled={false} patchFromCache={vi.fn()} />);
    expect(refreshCachedContacts).not.toHaveBeenCalled();
  });

  it("does not re-read after unmount", async () => {
    let finish: () => void = () => undefined;
    refreshCachedContacts.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    const patchFromCache = vi.fn();
    const { unmount } = render(
      <ContactsLiveSync username="alice" enabled patchFromCache={patchFromCache} />,
    );
    unmount();
    finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(patchFromCache).not.toHaveBeenCalled();
  });
});
