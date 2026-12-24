import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MailFolder, MailFolderRoleOperations } from "@/lib/api/wgw/mail-folder-roles";
import { SettingsMailFoldersDialog } from "@/settings-core/src/settings-mail-folders-dialog";
import { mailFolderLabels as L } from "@/settings-core/src/settings-mail-folders-labels";

afterEach(cleanup);

/** A mailbox on the server: choosing moves the role, as Mailbox/set does. */
function server(start: MailFolder[], fail = { list: 0 }) {
  let folders = start.map((folder) => ({ ...folder }));
  const give = (id: string, role: string) => {
    folders = folders.map((folder) =>
      folder.id === id
        ? { ...folder, role }
        : folder.role === role
          ? { ...folder, role: null }
          : folder,
    );
  };
  const operations: MailFolderRoleOperations = {
    list: vi.fn(async () => {
      if (fail.list-- > 0) throw new Error("offline");
      return folders.map((folder) => ({ ...folder }));
    }),
    choose: vi.fn(async (id, role) => give(id, role)),
    create: vi.fn(async (name, role) => {
      folders = [...folders, { id: `new-${name}`, path: name, role: null }];
      give(`new-${name}`, role);
    }),
  };
  return operations;
}

const FOLDERS: MailFolder[] = [
  { id: "i", path: "INBOX", role: "inbox" },
  { id: "s", path: "Sent", role: "sent" },
  { id: "v", path: "INBOX / Verzonden", role: null },
  { id: "t", path: "Trash", role: "trash" },
];

function open(operations: MailFolderRoleOperations) {
  render(
    <SettingsMailFoldersDialog
      open
      onOpenChange={() => {}}
      title="Your mailbox"
      accountId="mail-test000001"
      operations={operations}
    />,
  );
}

const trigger = (role: string) => screen.getByRole("combobox", { name: role });

describe("SettingsMailFoldersDialog", () => {
  it("shows the folder of each role, and none where the server has none", async () => {
    open(server(FOLDERS));
    await waitFor(() => expect(trigger(L.roles.sent).textContent).toContain("Sent"));
    expect(trigger(L.roles.trash).textContent).toContain("Trash");
    expect(trigger(L.roles.drafts).textContent).toContain(L.none);
    fireEvent.click(trigger(L.roles.sent));
    // The inbox is never offered; a role whose name exists offers no new folder.
    const options = screen.getAllByRole("option").map((option) => option.textContent);
    expect(options).toEqual(["Sent", "INBOX / Verzonden", "Trash"]);
  });

  it("chooses another folder and shows it after the server answered", async () => {
    const operations = server(FOLDERS);
    open(operations);
    await waitFor(() => expect(trigger(L.roles.sent).textContent).toContain("Sent"));
    fireEvent.click(trigger(L.roles.sent));
    fireEvent.click(screen.getByRole("option", { name: "INBOX / Verzonden" }));
    expect(operations.choose).toHaveBeenCalledWith("v", "sent");
    await waitFor(() => expect(trigger(L.roles.sent).textContent).toContain("INBOX / Verzonden"));
  });

  it("creates a folder for a role that has none", async () => {
    const operations = server(FOLDERS);
    open(operations);
    await waitFor(() => expect(trigger(L.roles.drafts).textContent).toContain(L.none));
    fireEvent.click(trigger(L.roles.drafts));
    fireEvent.click(screen.getByRole("option", { name: L.create(L.roles.drafts) }));
    expect(operations.create).toHaveBeenCalledWith("Drafts", "drafts");
    await waitFor(() => expect(trigger(L.roles.drafts).textContent).toContain("Drafts"));
  });

  it("offers Try again when the folders could not be loaded", async () => {
    const operations = server(FOLDERS, { list: 1 });
    open(operations);
    fireEvent.click(await screen.findByRole("button", { name: L.retry }));
    await waitFor(() => expect(trigger(L.roles.sent).textContent).toContain("Sent"));
  });

  it("says so when the server refuses a choice, and keeps the old folder", async () => {
    const operations = server(FOLDERS);
    operations.choose = vi.fn(async () => {
      throw new Error("refused");
    });
    open(operations);
    await waitFor(() => expect(trigger(L.roles.sent).textContent).toContain("Sent"));
    fireEvent.click(trigger(L.roles.sent));
    fireEvent.click(screen.getByRole("option", { name: "INBOX / Verzonden" }));
    expect((await screen.findByRole("alert")).textContent).toBe(L.saveError);
    expect(trigger(L.roles.sent).textContent).toContain("Sent");
  });
});
