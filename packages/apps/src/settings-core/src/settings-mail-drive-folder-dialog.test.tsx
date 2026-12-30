/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MailAccountRecord } from "@/lib/api/wgw/mail-account";
import { SettingsMailDriveFolderDialog } from "@/settings-core/src/settings-mail-drive-folder-dialog";
import { mailDriveFolderLabels as labels } from "@/settings-core/src/settings-mail-drive-folder-labels";
import type { SettingsMailDriveFolderPickerProps } from "@/settings-core/src/settings-mail-drive-folder-picker";

function account(over: Partial<MailAccountRecord> = {}): MailAccountRecord {
  return {
    accountId: "mail-test000001",
    kind: "personal",
    teamSlug: null,
    name: "Bob",
    email: "bob@example.net",
    imap: { host: "imap.example.net", port: 993, security: "ssl", username: "bob@example.net" },
    smtp: { host: "smtp.example.net", port: 465, security: "ssl", username: null },
    passwordSet: true,
    smtpPasswordSet: false,
    status: "ok",
    lastError: null,
    lastFetchedAt: null,
    driveFolder: null,
    ...over,
  };
}

const picked: SettingsMailDriveFolderPickerProps[] = [];
/** Stands in for Drive's picker: records how it was opened and picks one folder. */
function FakePicker(props: SettingsMailDriveFolderPickerProps) {
  picked.push(props);
  return (
    <button type="button" onClick={() => props.onConfirm("/users/bob/Projects/Receipts")}>
      Pick Receipts
    </button>
  );
}

function open(mailbox: MailAccountRecord, failed: string | null = null, teamName?: string) {
  const chooseDriveFolder = vi.fn(async () => failed);
  const folderIdOf = vi.fn(async () => "node-receipts");
  render(
    <SettingsMailDriveFolderDialog
      open
      onOpenChange={() => undefined}
      title="Your mailbox"
      account={mailbox}
      teamName={teamName}
      username="bob"
      controller={{ chooseDriveFolder, busy: null }}
      picker={FakePicker}
      folderIdOf={folderIdOf}
    />,
  );
  return { chooseDriveFolder, folderIdOf };
}

afterEach(() => {
  cleanup();
  picked.length = 0;
});

describe("Attachments folder dialog", () => {
  it("shows Mail attachments when nothing is chosen, and offers no reset", () => {
    open(account());
    expect(screen.getByText(labels.defaultFolder)).toBeTruthy();
    expect(screen.queryByRole("button", { name: labels.useDefault })).toBeNull();
  });

  it("chooses a picked folder in My Drive by its id", async () => {
    const { chooseDriveFolder, folderIdOf } = open(account());
    fireEvent.click(screen.getByRole("button", { name: labels.choose }));
    fireEvent.click(await screen.findByRole("button", { name: "Pick Receipts" }));

    await waitFor(() => expect(chooseDriveFolder).toHaveBeenCalledWith("node-receipts"));
    expect(folderIdOf).toHaveBeenCalledWith("/users/bob/Projects/Receipts", "bob");
    expect(picked[0]).toMatchObject({ teamSlug: null, driveName: labels.myDrive, username: "bob" });
    // The picker closed after the pick.
    expect(screen.queryByRole("button", { name: "Pick Receipts" })).toBeNull();
  });

  it("shows the chosen folder and goes back to Mail attachments", async () => {
    const { chooseDriveFolder } = open(
      account({ driveFolder: { id: "node-receipts", path: "Projects / Receipts" } }),
    );
    expect(screen.getByText(`${labels.myDrive} / Projects / Receipts`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: labels.useDefault }));
    await waitFor(() => expect(chooseDriveFolder).toHaveBeenCalledWith(null));
  });

  it("a Team mailbox picks in the Team's Drive only", async () => {
    open(account({ kind: "team", teamSlug: "studio" }), null, "Studio");
    fireEvent.click(screen.getByRole("button", { name: labels.choose }));
    await screen.findByRole("button", { name: "Pick Receipts" });
    expect(picked[0]).toMatchObject({ teamSlug: "studio", driveName: labels.teamDrive("Studio") });
  });

  it("says so when the server refuses the folder", async () => {
    open(account(), "Check the mail server, port and username.");
    fireEvent.click(screen.getByRole("button", { name: labels.choose }));
    fireEvent.click(await screen.findByRole("button", { name: "Pick Receipts" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", labels.failed);
  });
});
