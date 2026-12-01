import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ContactsAddressBookDialog,
  contactsAddressBookDialogLabelsFrom,
} from "@/contacts-core/src/contacts-addressbook-dialog";
import type { ContactsAppleContactsSource } from "@/contacts-core/src/contacts-apple-contacts";
import { defaultContactsLabels } from "@/contacts-core/src/contacts-labels";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import { TooltipProvider } from "@/ui/tooltip";

const labels = contactsAddressBookDialogLabelsFrom(defaultContactsLabels);

function source(overrides: Partial<ContactsAppleContactsSource> = {}): ContactsAppleContactsSource {
  return {
    username: "ada",
    serverUrl: "https://work.example",
    readTwoFactorOn: vi.fn().mockResolvedValue(false),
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
      expect.objectContaining({ scope: { service: "carddav", collection: "group-design" } }),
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
});
