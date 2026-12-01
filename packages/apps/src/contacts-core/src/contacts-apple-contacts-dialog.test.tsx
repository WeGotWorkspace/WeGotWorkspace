import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
const row = (scope: AppPassword["scope"], available = true): AppPassword => ({
  id: 1,
  name: "Design contacts",
  createdAt: "2026-12-01T00:00:00Z",
  lastUsedAt: null,
  lastUsedClient: null,
  scope,
  available,
});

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
    const listAppPasswords = vi
      .fn()
      .mockResolvedValue([row({ apps: ["contacts"], owner: "group-design", ownerName: "Design" })]);
    renderDialog("group-design", source({ listAppPasswords }));
    expect(await screen.findByText(labels.appleContactsStatusOn)).toBeTruthy();
    expect(button()).not.toBeNull();
    // The dialog opens again from On, to make one more password.
    fireEvent.click(button()!);
    expect(await screen.findByLabelText(labels.appleContactsPasswordLabel)).toBeTruthy();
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
});
