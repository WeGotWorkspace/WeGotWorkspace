import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ContactsAddressBookDialog,
  contactsAddressBookDialogLabelsFrom,
} from "@/contacts-core/src/contacts-addressbook-dialog";
import type { ContactsAppleContactsSource } from "@/contacts-core/src/contacts-apple-contacts";
import { defaultContactsLabels } from "@/contacts-core/src/contacts-labels";
import type { AppPassword } from "@/lib/api/wgw/app-passwords";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import { TooltipProvider } from "@/ui/tooltip";

const labels = contactsAddressBookDialogLabelsFrom(defaultContactsLabels);

function source(overrides: Partial<ContactsAppleContactsSource> = {}): ContactsAppleContactsSource {
  return {
    username: "ada",
    serverUrl: "https://work.example",
    readTwoFactorOn: vi.fn().mockResolvedValue(false),
    listAppPasswords: vi.fn().mockResolvedValue([]),
    revokeAppPassword: vi.fn().mockResolvedValue(undefined),
    createAppPassword: vi.fn().mockResolvedValue({
      password: "abcdefghijklmnop",
      appPassword: { id: 1 },
    }),
    ...overrides,
  } as ContactsAppleContactsSource;
}

function renderDialog(bookId: string, appleContacts?: ContactsAppleContactsSource) {
  return render(
    <TooltipProvider>
      <ContactsAddressBookDialog
        dialog={{ bookId, name: "Design", mayShare: false, isSharee: false, shareWith: null }}
        labels={labels}
        onClose={vi.fn()}
        appleContacts={appleContacts}
      />
    </TooltipProvider>,
  );
}

const field = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;
const row = (scope: AppPassword["scope"], available = true, id = "1"): AppPassword => ({
  id,
  name: "Design contacts",
  createdAt: "2026-12-01T00:00:00Z",
  lastUsedAt: null,
  lastUsedClient: null,
  scope,
  available,
});

const OWN = {
  apps: ["contacts"],
  owner: "group-design",
  ownerName: "Design",
} as AppPassword["scope"];
const serving = (rows: AppPassword[] = [row(OWN, true, "7")]) => vi.fn().mockResolvedValue(rows);
const regenerateButton = () =>
  screen.findByRole("button", { name: labels.appleContactsRegenerateLabel });

const button = () => screen.queryByRole("button", { name: labels.appleContactsButton });

describe("Add to Apple Contacts", () => {
  beforeEach(() => {
    cleanup();
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
  });
  afterEach(cleanup);

  it("shows the section for a Team address book only", () => {
    renderDialog("default", source());
    expect(button()).toBeNull();
    cleanup();
    renderDialog("group-design");
    expect(button()).toBeNull();
    cleanup();
    renderDialog("group-design", source());
    expect(button()).not.toBeNull();
  });

  it("creates the password, then shows server, username and password once", async () => {
    const src = source();
    renderDialog("group-design", src);
    fireEvent.click(button()!);
    fireEvent.change(await screen.findByLabelText(labels.appleContactsPasswordLabel), {
      target: { value: "hunter2" },
    });
    fireEvent.click(screen.getByRole("button", { name: labels.appleContactsCreate }));

    await waitFor(() =>
      expect(field(labels.appleContactsAppPasswordLabel)).toBe("abcd efgh ijkl mnop"),
    );
    expect(src.createAppPassword).toHaveBeenCalledWith(
      expect.objectContaining({ scope: { apps: ["contacts"], owner: "group-design" } }),
    );
    expect(field(labels.appleContactsServerLabel)).toBe("https://work.example");
    expect(field(labels.appleContactsUsernameLabel)).toBe("ada");
    expect(screen.getByText(labels.appleContactsStep3)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy password" })).toBeTruthy();
  });

  it("stays open while the create request is out, and shows the password once it is back", async () => {
    let finish: (value: { password: string; appPassword: { id: number } }) => void = () => {};
    const src = source({
      createAppPassword: vi.fn().mockReturnValue(
        new Promise((resolve) => {
          finish = resolve;
        }),
      ),
    });
    renderDialog("group-design", src);
    fireEvent.click(button()!);
    fireEvent.change(await screen.findByLabelText(labels.appleContactsPasswordLabel), {
      target: { value: "hunter2" },
    });
    fireEvent.click(screen.getByRole("button", { name: labels.appleContactsCreate }));
    await waitFor(() => expect(src.createAppPassword).toHaveBeenCalled());

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(src.revokeAppPassword).not.toHaveBeenCalled();

    finish({ password: "abcdefghijklmnop", appPassword: { id: 2 } });
    await waitFor(() =>
      expect(field(labels.appleContactsAppPasswordLabel)).toBe("abcd efgh ijkl mnop"),
    );
  });

  it("keeps step 1 and says so under the field for a wrong password", async () => {
    const src = source({
      createAppPassword: vi
        .fn()
        .mockRejectedValue(new WgwRequestError("no", 403, "current_password_invalid")),
    });
    renderDialog("group-design", src);
    fireEvent.click(button()!);
    fireEvent.change(await screen.findByLabelText(labels.appleContactsPasswordLabel), {
      target: { value: "nope" },
    });
    fireEvent.click(screen.getByRole("button", { name: labels.appleContactsCreate }));
    expect(await screen.findByText(labels.appleContactsWrongPassword)).toBeTruthy();
    expect(screen.queryByLabelText(labels.appleContactsServerLabel)).toBeNull();
  });

  it("shows an Off tag when no app password serves the book", async () => {
    renderDialog("group-design", source());
    expect(await screen.findByText(labels.appleContactsStatusOff)).toBeTruthy();
    expect(screen.queryByText(labels.appleContactsStatusOn)).toBeNull();
  });

  it("offers the Set up button in both states", async () => {
    renderDialog("group-design", source());
    expect(await screen.findByText(labels.appleContactsStatusOff)).toBeTruthy();
    expect(button()).not.toBeNull();
    cleanup();
    renderDialog("group-design", source({ listAppPasswords: serving() }));
    expect(await screen.findByText(labels.appleContactsStatusOn)).toBeTruthy();
    expect(button()).not.toBeNull();
  });

  it("stays Off for passwords that do not name this book's owner", async () => {
    const rows = [
      row({ apps: ["contacts"], owner: null, ownerName: null }),
      row({ apps: null, owner: null, ownerName: null }),
      row({ apps: ["contacts"], owner: "group-sales", ownerName: "Sales" }),
      row({ apps: ["calendar"], owner: "group-design", ownerName: "Design" }),
      row(OWN, false),
    ];
    renderDialog("group-design", source({ listAppPasswords: serving(rows) }));
    expect(await screen.findByText(labels.appleContactsStatusOff)).toBeTruthy();
  });

  it("shows an On tag when an active app password serves the book", async () => {
    const listAppPasswords = vi
      .fn()
      .mockResolvedValue([row({ apps: ["contacts"], owner: "group-design", ownerName: "Design" })]);
    renderDialog("group-design", source({ listAppPasswords }));
    expect(await screen.findByText(labels.appleContactsStatusOn)).toBeTruthy();
  });

  it("shows no tag while the list loads or when it cannot be read", async () => {
    const pending = source({ listAppPasswords: vi.fn().mockReturnValue(new Promise(() => {})) });
    renderDialog("group-design", pending);
    expect(button()).not.toBeNull();
    expect(screen.queryByText(labels.appleContactsStatusOff)).toBeNull();
    cleanup();
    const failing = source({ listAppPasswords: vi.fn().mockRejectedValue(new Error("down")) });
    renderDialog("group-design", failing);
    await waitFor(() => expect(failing.listAppPasswords).toHaveBeenCalled());
    expect(screen.queryByText(labels.appleContactsStatusOff)).toBeNull();
    expect(screen.queryByText(labels.appleContactsStatusOn)).toBeNull();
  });

  it("reads the list again after the setup dialog closes", async () => {
    const listAppPasswords = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValue([row({ apps: null, owner: "group-design", ownerName: "Design" })]);
    renderDialog("group-design", source({ listAppPasswords }));
    await screen.findByText(labels.appleContactsStatusOff);
    fireEvent.click(button()!);
    fireEvent.click(await screen.findByRole("button", { name: labels.cancel }));
    expect(await screen.findByText(labels.appleContactsStatusOn)).toBeTruthy();
    expect(button()).not.toBeNull();
    expect(listAppPasswords).toHaveBeenCalledTimes(2);
  });

  describe("with a password for the book already", () => {
    async function openOn(src: ContactsAppleContactsSource) {
      renderDialog("group-design", src);
      await screen.findByText(labels.appleContactsStatusOn);
      fireEvent.click(button()!);
    }
    const field = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;

    it("opens on the account with the password masked and asks for nothing", async () => {
      await openOn(source({ listAppPasswords: serving() }));
      await regenerateButton();
      expect(field(labels.appleContactsAppPasswordLabel)).toBe("••••••••••••••••");
      expect(field(labels.appleContactsServerLabel)).toBe("https://work.example");
      expect(screen.queryByLabelText(labels.appleContactsPasswordLabel)).toBeNull();
    });

    it("does nothing when the Regenerate confirm is cancelled", async () => {
      const src = source({ listAppPasswords: serving() });
      await openOn(src);
      fireEvent.click(await regenerateButton());
      expect(await screen.findByText(labels.appleContactsRegenerateTitle)).toBeTruthy();
      const confirm = screen.getByRole("alertdialog");
      fireEvent.click(within(confirm).getByRole("button", { name: labels.cancel }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      expect(src.createAppPassword).not.toHaveBeenCalled();
      expect(src.revokeAppPassword).not.toHaveBeenCalled();
      expect(await regenerateButton()).toBeTruthy();
    });

    async function regenerate(src: ContactsAppleContactsSource) {
      await openOn(src);
      fireEvent.click(await regenerateButton());
      const confirm = await screen.findByRole("alertdialog");
      fireEvent.click(
        within(confirm).getByRole("button", { name: labels.appleContactsRegenerate }),
      );
      // Now the account password is asked for, then a new password is made.
      fireEvent.change(await screen.findByLabelText(labels.appleContactsPasswordLabel), {
        target: { value: "hunter2" },
      });
      fireEvent.click(screen.getByRole("button", { name: labels.appleContactsCreate }));
    }

    it("asks for the password, creates the new one, then revokes only this shape", async () => {
      const calls: string[] = [];
      const rows = [
        row(OWN, true, "7"),
        row(OWN, true, "8"),
        // Other shapes stay: every owner, another Team, other apps, more apps.
        row({ apps: ["contacts"], owner: null, ownerName: null }, true, "9"),
        row({ apps: ["contacts"], owner: "group-sales", ownerName: "Sales" }, true, "10"),
        row({ apps: ["calendar"], owner: "group-design", ownerName: "Design" }, true, "11"),
        row(
          { apps: ["contacts", "calendar"], owner: "group-design", ownerName: "Design" },
          true,
          "12",
        ),
      ];
      const src = source({
        listAppPasswords: serving(rows),
        createAppPassword: vi.fn().mockImplementation(async () => {
          calls.push("create");
          return { password: "abcdefghijklmnop", appPassword: { id: 20 } };
        }),
        revokeAppPassword: vi.fn().mockImplementation(async (id: number) => {
          calls.push(`revoke ${id}`);
        }),
      });
      await regenerate(src);
      await waitFor(() =>
        expect(field(labels.appleContactsAppPasswordLabel)).toBe("abcd efgh ijkl mnop"),
      );
      expect(calls).toEqual(["create", "revoke 7", "revoke 8"]);
      expect(src.createAppPassword).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Design contacts",
          scope: { apps: ["contacts"], owner: "group-design" },
        }),
      );
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("does not revoke anything when making the new password fails", async () => {
      const src = source({
        listAppPasswords: serving(),
        createAppPassword: vi
          .fn()
          .mockRejectedValue(new WgwRequestError("no", 403, "current_password_invalid")),
      });
      await regenerate(src);
      expect(await screen.findByText(labels.appleContactsWrongPassword)).toBeTruthy();
      expect(src.revokeAppPassword).not.toHaveBeenCalled();
    });

    it("says the new password works when the old one could not be revoked", async () => {
      const src = source({
        listAppPasswords: serving(),
        revokeAppPassword: vi.fn().mockRejectedValue(new Error("down")),
      });
      await regenerate(src);
      expect(await screen.findByText(labels.appleContactsRevokeFailed)).toBeTruthy();
      expect(field(labels.appleContactsAppPasswordLabel)).toBe("abcd efgh ijkl mnop");
    });

    it("falls back to the first-time flow while the list is not loaded", async () => {
      renderDialog(
        "group-design",
        source({ listAppPasswords: vi.fn().mockReturnValue(new Promise(() => {})) }),
      );
      fireEvent.click(button()!);
      expect(await screen.findByLabelText(labels.appleContactsPasswordLabel)).toBeTruthy();
      expect(screen.queryByLabelText(labels.appleContactsRegenerateLabel)).toBeNull();
    });
  });
});
