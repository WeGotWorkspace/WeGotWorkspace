import { describe, expect, it } from "vitest";
import { externalAccountMayOpen, isCollaboratorOnlyPath } from "@/lib/api/wgw/external-account";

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

describe("pages a Project collaborator may open (#2841 chunk G)", () => {
  it("opens the Project's apps and Settings", () => {
    for (const path of [
      "/calendar",
      "/calendar/month/2026-12-14",
      "/tasks/state/all",
      "/notes",
      "/settings/profile",
      "/drive",
    ]) {
      expect(externalAccountMayOpen(path, true)).toBe(true);
    }
  });

  it("never opens Contacts, Mail, the dashboard or Admin", () => {
    for (const path of ["/", "/contacts", "/mail", "/admin", "/calendarx"]) {
      expect(externalAccountMayOpen(path, true)).toBe(false);
    }
  });

  it("knows which pages wait for the Projects before a file guest is sent away", () => {
    expect(isCollaboratorOnlyPath("/calendar")).toBe(true);
    expect(isCollaboratorOnlyPath("/settings")).toBe(true);
    expect(isCollaboratorOnlyPath("/drive")).toBe(false);
    expect(isCollaboratorOnlyPath("/contacts")).toBe(false);
  });
});
