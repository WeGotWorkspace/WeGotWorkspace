import { describe, expect, it } from "vitest";
import type { MailUIData } from "@/lib/models/mail-types";
import type { WorkspaceProject } from "@/lib/projects/projects-store";
import { mailDataInScope } from "@/mail-core/src/use-mail-project-scope";

const project = (id: string, teamSlug: string) =>
  ({ id, teamSlug, isDefault: false, name: id, teamName: teamSlug }) as WorkspaceProject;
const projects = [project("launch", "design"), project("deal", "sales")];

const mailbox = (accountId: string) => ({
  id: `${accountId}:inbox`,
  accountId,
  name: "Inbox",
  role: "inbox" as const,
});
const thread = (accountId: string) =>
  ({ id: `${accountId}:t1`, accountId }) as MailUIData["threads"][number];

const data = {
  accounts: [
    { id: "me", name: "Me", address: "me@x", color: "", kind: "personal" },
    {
      id: "design",
      name: "Design",
      address: "design@x",
      color: "",
      kind: "team",
      teamId: "design",
    },
    { id: "sales", name: "Sales", address: "sales@x", color: "", kind: "team", teamId: "sales" },
  ],
  mailboxes: [mailbox("me"), mailbox("design"), mailbox("sales")],
  threads: [thread("me"), thread("design"), thread("sales")],
  contacts: [],
} as unknown as MailUIData;

const kept = (scoped: MailUIData) => ({
  accounts: scoped.accounts.map((account) => account.id),
  mailboxes: scoped.mailboxes.map((item) => item.accountId),
  threads: scoped.threads.map((item) => item.accountId),
});

describe("mailDataInScope", () => {
  it("All Teams keeps every mailbox", () => {
    expect(mailDataInScope(data, "all", projects)).toBe(data);
  });

  it("a Team keeps only that Team's mailbox, its folders and its mail", () => {
    expect(kept(mailDataInScope(data, "t:design", projects))).toEqual({
      accounts: ["design"],
      mailboxes: ["design"],
      threads: ["design"],
    });
  });

  it("a Project keeps its Team's mailbox (there is no Project mailbox)", () => {
    expect(kept(mailDataInScope(data, "p:deal", projects)).accounts).toEqual(["sales"]);
  });

  it("Personal keeps only the personal mailbox", () => {
    expect(kept(mailDataInScope(data, "personal", projects))).toEqual({
      accounts: ["me"],
      mailboxes: ["me"],
      threads: ["me"],
    });
  });

  it("a Team without a mailbox shows none", () => {
    expect(mailDataInScope(data, "t:support", projects).accounts).toEqual([]);
  });

  it("an unknown Project narrows nothing", () => {
    expect(mailDataInScope(data, "p:gone", projects)).toBe(data);
  });
});
