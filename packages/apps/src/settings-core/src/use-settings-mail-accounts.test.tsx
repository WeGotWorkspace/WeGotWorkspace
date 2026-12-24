/** @vitest-environment jsdom */
import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { MailAccount } from "@/lib/models/mail-types";
import { useSettingsMailAccounts } from "@/settings-core/src/use-settings-mail-accounts";

const own: MailAccount = {
  id: "mail-own",
  kind: "personal",
  name: "Me",
  address: "me@x.example",
  color: "#000",
};

describe("useSettingsMailAccounts", () => {
  it("uses given accounts without reading", () => {
    const load = vi.fn(async () => []);
    const given = [own];
    const { result } = renderHook(() => useSettingsMailAccounts(given, load));
    expect(result.current).toBe(given);
    expect(load).not.toHaveBeenCalled();
  });

  it("reads the mailboxes once, null until known", async () => {
    const load = vi.fn(async () => [own]);
    const { result } = renderHook(() => useSettingsMailAccounts(undefined, load));
    expect(result.current).toBeNull();
    await waitFor(() => expect(result.current).toEqual([own]));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("stays null when the read fails (signatures hidden)", async () => {
    const load = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const { result } = renderHook(() => useSettingsMailAccounts(undefined, load));
    await waitFor(() => expect(load).toHaveBeenCalled());
    expect(result.current).toBeNull();
  });
});
