import { describe, expect, it, vi } from "vitest";
import { pacedByRequests } from "@/lib/api/wgw/mail-jmap-session";
import type { MailJmapCall } from "@/lib/offline/mail/mail-sync";

const acquired = vi.hoisted(() => ({ slots: 0 }));

vi.mock("@/lib/offline/core/background-sync-pacer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/offline/core/background-sync-pacer")>()),
  backgroundSyncPacer: () => ({
    acquire: async () => {
      acquired.slots += 1;
    },
    reportSuccess: () => {},
    reportRateLimited: () => {},
  }),
}));

describe("pacedByRequests (#3263)", () => {
  it("takes one pacer slot for each request the page before sent", async () => {
    const call: MailJmapCall = async () => new Map();
    const page = pacedByRequests(call, "first");
    const sends = [3, 2, 1, 2];
    const before: number[] = [];
    for (const requests of sends) {
      const start = acquired.slots;
      await page(async (counted) => {
        before.push(acquired.slots - start);
        for (let n = 0; n < requests; n += 1) await counted([]);
      });
    }
    // The first page takes one slot; each later page pays for the page before it.
    expect(before).toEqual([1, 3, 2, 1]);
  });
});
