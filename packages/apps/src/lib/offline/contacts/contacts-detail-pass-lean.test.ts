/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runContactsBackgroundPasses } from "@/lib/offline/contacts/contacts-detail-pass";
import { setStorageMode } from "@/lib/offline/core/storage-policy";

const fetchContactCardDetails = vi.fn();
const runContactsPhotoPass = vi.fn();
let pending: { id: string; cardIds: string[] } | null = null;

vi.mock("@/lib/api/wgw/contacts-bootstrap", () => ({
  fetchContactCardDetails: (...args: unknown[]) => fetchContactCardDetails(...args),
}));
vi.mock("@/lib/offline/core/browser-online", () => ({ readBrowserOnline: () => true }));
vi.mock("@/lib/offline/contacts/contacts-offline-store", () => ({
  readContactsDetailPassRun: async () => pending,
  saveContactsDetailPage: async () => ({ changed: 0, superseded: false }),
}));
vi.mock("@/lib/offline/contacts/contacts-cache-changed", () => ({
  notifyContactsCacheChanged: vi.fn(),
}));
vi.mock("@/lib/offline/contacts/contacts-photo-pass", () => ({
  runContactsPhotoPass: (...args: unknown[]) => runContactsPhotoPass(...args),
}));
vi.mock("@/lib/offline/core/opened-items", () => ({
  readOpenedItemIds: async () => new Set(["c204"]),
}));

describe("runContactsBackgroundPasses by storage mode", () => {
  beforeEach(() => {
    localStorage.clear();
    fetchContactCardDetails.mockReset().mockImplementation(async () => {
      pending = null;
    });
    runContactsPhotoPass.mockReset().mockResolvedValue(undefined);
    pending = { id: "pass", cardIds: Array.from({ length: 205 }, (_, i) => `c${i}`) };
  });

  it("completes every partial card and fetches photos in full, as before", async () => {
    await runContactsBackgroundPasses("alice");
    expect(fetchContactCardDetails.mock.calls[0]?.[0]).toHaveLength(205);
    expect(runContactsPhotoPass).toHaveBeenCalledTimes(1);
  });

  it("completes the first cards and the opened ones, and skips photos, in lean", async () => {
    setStorageMode("contacts", "lean");
    await runContactsBackgroundPasses("alice");
    const ids = fetchContactCardDetails.mock.calls[0]?.[0] as string[];
    expect(ids).toHaveLength(201);
    expect(ids).toContain("c204");
    expect(ids).not.toContain("c203");
    expect(runContactsPhotoPass).not.toHaveBeenCalled();
  });
});
