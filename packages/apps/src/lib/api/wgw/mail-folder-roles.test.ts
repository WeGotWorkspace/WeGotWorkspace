import { describe, expect, it, vi } from "vitest";
import { mailFolderRoleOperations } from "@/lib/api/wgw/mail-folder-roles";

type Invocation = [string, Record<string, unknown>, string];

function client(answer: [string, Record<string, unknown>]) {
  const sent: Record<string, unknown>[] = [];
  const request = vi.fn(async (calls: Invocation[]) => {
    sent.push(calls[0][1]);
    return { methodResponses: [[answer[0], answer[1], "r"]], sessionState: "s" };
  });
  const fake = { request } as unknown as NonNullable<
    Parameters<typeof mailFolderRoleOperations>[1]
  >;
  return { fake, sent };
}

describe("mailFolderRoleOperations", () => {
  it("lists folders with their full path, sorted", async () => {
    const { fake, sent } = client([
      "Mailbox/get",
      {
        list: [
          { id: "q", name: "Q1", parentId: "p", role: null },
          { id: "p", name: "Projects", parentId: null, role: null },
          { id: "s", name: "Sent", parentId: null, role: "sent" },
        ],
      },
    ]);
    const folders = await mailFolderRoleOperations("mail-a", fake).list();
    expect(folders).toEqual([
      { id: "p", path: "Projects", role: null },
      { id: "q", path: "Projects / Q1", role: null },
      { id: "s", path: "Sent", role: "sent" },
    ]);
    expect(sent[0]).toMatchObject({ accountId: "mail-a", ids: null });
  });

  it("reads the session once before the first call", async () => {
    const order: string[] = [];
    const fake = {
      connect: vi.fn(async () => {
        order.push("connect");
      }),
      request: vi.fn(async () => {
        order.push("request");
        return { methodResponses: [["Mailbox/get", { list: [] }, "r"]], sessionState: "s" };
      }),
    } as unknown as NonNullable<Parameters<typeof mailFolderRoleOperations>[1]>;
    const operations = mailFolderRoleOperations("mail-a", fake);
    await operations.list();
    await operations.list();
    expect(order).toEqual(["connect", "request", "request"]);
  });

  it("chooses and creates through Mailbox/set role", async () => {
    const { fake, sent } = client(["Mailbox/set", { updated: { v: null } }]);
    const operations = mailFolderRoleOperations("mail-a", fake);
    await operations.choose("v", "sent");
    await operations.create("Archive", "archive");
    expect(sent[0]).toEqual({
      accountId: "mail-a",
      update: { v: { role: "sent" } },
    });
    expect(sent[1]).toEqual({
      accountId: "mail-a",
      create: { f: { name: "Archive", parentId: null, role: "archive" } },
    });
  });

  it("throws when the server refuses or answers with an error", async () => {
    const refused = client([
      "Mailbox/set",
      { notUpdated: { i: { description: "The inbox keeps its role." } } },
    ]);
    await expect(
      mailFolderRoleOperations("mail-a", refused.fake).choose("i", "trash"),
    ).rejects.toThrow("The inbox keeps its role.");
    const failed = client(["error", { type: "serverFail" }]);
    await expect(mailFolderRoleOperations("mail-a", failed.fake).list()).rejects.toThrow();
  });
});
