import { describe, expect, it } from "vitest";
import type { MailAccount } from "@/lib/models/mail-types";
import { mailSidebarAccounts } from "@/mail-core/src/mail-sidebar-accounts";

const personal = (id: string): MailAccount => ({
  id,
  name: id,
  address: `${id}@example.org`,
  color: "#000",
  kind: "personal",
});
const team = (id: string, teamId: string, name = id): MailAccount => ({
  id,
  name,
  address: `${id}@example.org`,
  color: "#000",
  kind: "team",
  teamId,
});

describe("mailSidebarAccounts", () => {
  it("puts the personal mailbox first and Team mailboxes A to Z", () => {
    const ids = mailSidebarAccounts([
      team("studio", "t2", "Design studio"),
      personal("me"),
      team("support", "t1", "Support"),
    ]).map((account) => account.id);
    expect(ids).toEqual(["me", "studio", "support"]);
  });

  it("shows at most one mailbox per Team and one personal mailbox", () => {
    const ids = mailSidebarAccounts([
      personal("me"),
      personal("me-again"),
      team("support", "t1"),
      team("support-2", "t1"),
    ]).map((account) => account.id);
    expect(ids).toEqual(["me", "support"]);
  });

  it("works without a personal mailbox", () => {
    expect(mailSidebarAccounts([team("support", "t1")]).map((a) => a.id)).toEqual(["support"]);
  });
});
