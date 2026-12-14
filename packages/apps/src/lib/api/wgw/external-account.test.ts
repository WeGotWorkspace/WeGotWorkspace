import { describe, expect, it } from "vitest";
import { externalAccountMayOpen } from "@/lib/api/wgw/external-account";

describe("pages someone from outside may open (Epic #2840)", () => {
  it("opens Drive, Docs and Sheets, and nothing else", () => {
    for (const path of ["/drive", "/docs", "/sheets", "/docs/anything"]) {
      expect(externalAccountMayOpen(path)).toBe(true);
    }
    for (const path of ["/", "/overview", "/calendar", "/settings", "/drivex", "/admin"]) {
      expect(externalAccountMayOpen(path)).toBe(false);
    }
  });
});
