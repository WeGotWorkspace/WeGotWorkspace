import { describe, expect, it } from "vitest";
import { externalAccountMayOpen } from "@/lib/api/wgw/external-account";

describe("pages someone from outside may open (Epic #2840)", () => {
  it("opens Drive, Docs, Sheets and Meet, and nothing else", () => {
    for (const path of ["/drive", "/docs", "/sheets", "/docs/anything", "/meet"]) {
      expect(externalAccountMayOpen(path)).toBe(true);
    }
    for (const path of [
      "/",
      "/overview",
      "/calendar",
      "/settings",
      "/drivex",
      "/admin",
      "/meetx",
    ]) {
      expect(externalAccountMayOpen(path)).toBe(false);
    }
  });

  it("opens a Project channel: a collaborator calls and chats there (Epic #2841 chunk E)", () => {
    // The server decides which channels: a guest reads and joins only their Projects' channels.
    expect(externalAccountMayOpen("/meet/channels/chat-launch-abc")).toBe(true);
  });
});
