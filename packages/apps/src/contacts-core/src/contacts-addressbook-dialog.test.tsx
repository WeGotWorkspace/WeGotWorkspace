import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { chooseRowMenuItem } from "@/share-ui/share-row-menu.testing";
import { shareLabels } from "@/share-ui/share-labels";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ContactsAddressBookDialog,
  contactsAddressBookDialogLabelsFrom,
} from "@/contacts-core/src/contacts-addressbook-dialog";
import { defaultContactsLabels } from "@/contacts-core/src/contacts-labels";
import { CONTACTS_VIEW_PREFS_STORAGE_KEY } from "@/contacts-core/src/contacts-view-prefs";
import { noTeamYetCopy } from "@/share-ui/share-labels";
import { TooltipProvider } from "@/ui/tooltip";

const labels = contactsAddressBookDialogLabelsFrom(defaultContactsLabels);

function renderDialog(ui: ReactElement) {
  return render(<TooltipProvider>{ui}</TooltipProvider>);
}

function stubMatchMedia() {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

describe("ContactsAddressBookDialog", () => {
  beforeEach(() => {
    cleanup();
    stubMatchMedia();
    window.localStorage.removeItem(CONTACTS_VIEW_PREFS_STORAGE_KEY);
  });

  it("keeps the name read-only and has no delete control", () => {
    renderDialog(
      <ContactsAddressBookDialog
        dialog={{
          bookId: "default",
          name: "Ada",
          mayShare: true,
          isSharee: false,
          shareWith: null,
        }}
        labels={labels}
        onClose={vi.fn()}
        share={{
          online: true,
          onSearchPrincipals: async () => [],
          onPatchShareWith: async () => undefined,
        }}
      />,
    );

    const name = screen.getByLabelText(defaultContactsLabels.addressBookNameLabel);
    expect(name).toBeInstanceOf(HTMLInputElement);
    expect((name as HTMLInputElement).readOnly).toBe(true);
    expect((name as HTMLInputElement).value).toBe("Personal");
    expect(screen.getByText(defaultContactsLabels.shareAddressBookTitle)).toBeTruthy();
    expect(screen.queryByRole("button", { name: defaultContactsLabels.delete })).toBeNull();
    expect(
      screen.getByRole("button", { name: defaultContactsLabels.addressBookDialogDone }),
    ).toBeTruthy();
    // Address books have no colour: no swatch, no picker.
    expect(screen.queryByRole("button", { name: /colou?r/i })).toBeNull();
  });

  it("tells a viewer without a Team in the share section", () => {
    renderDialog(
      <ContactsAddressBookDialog
        dialog={{
          bookId: "default",
          name: "Ada",
          mayShare: true,
          isSharee: false,
          shareWith: null,
        }}
        labels={labels}
        onClose={vi.fn()}
        share={{
          online: true,
          noTeam: true,
          onSearchPrincipals: async () => [],
          onPatchShareWith: async () => undefined,
        }}
      />,
    );

    expect(screen.getByText(noTeamYetCopy)).toBeTruthy();
  });

  it("hides share UI for a sharee and offers remove", () => {
    renderDialog(
      <ContactsAddressBookDialog
        dialog={{
          bookId: "shared-42",
          name: "Alice",
          mayShare: false,
          isSharee: true,
          shareWith: null,
        }}
        labels={labels}
        onClose={vi.fn()}
        onRemoveShared={vi.fn()}
      />,
    );

    expect(screen.queryByText(defaultContactsLabels.shareAddressBookTitle)).toBeNull();
    expect(
      screen.getByRole("button", { name: defaultContactsLabels.removeSharedAddressBook }),
    ).toBeTruthy();
  });

  describe("save state tag", () => {
    const tag = () => screen.getByRole("status");
    const shared = (onPatchShareWith: () => Promise<void>) =>
      renderDialog(
        <ContactsAddressBookDialog
          dialog={{
            bookId: "default",
            name: "Ada",
            mayShare: true,
            isSharee: false,
            shareWith: {
              alice: { mayRead: true, mayWrite: false, mayShare: false, mayDelete: false },
            },
          }}
          labels={labels}
          onClose={vi.fn()}
          share={{
            online: true,
            knownPrincipals: [{ id: "alice", displayName: "Alice", principalType: "user" }],
            onSearchPrincipals: async () => [],
            onPatchShareWith,
          }}
        />,
      );
    const removeAlice = async () => {
      await chooseRowMenuItem("Alice", shareLabels.removeGrant);
      fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    };

    it("is quiet until something changes", () => {
      shared(async () => undefined);
      expect(tag().className).toContain("autosave-status--faded");
    });

    it("shows Saving while a share change runs, then Saved", async () => {
      let finish: () => void = () => undefined;
      shared(() => new Promise<void>((resolve) => (finish = resolve)));
      await removeAlice();
      await waitFor(() => expect(tag().textContent).toBe("Saving"));
      finish();
      await waitFor(() => expect(tag().textContent).toBe("Saved"));
    });

    it("shows Unsaved when a share change fails", async () => {
      shared(() => Promise.reject(new Error("no")));
      await removeAlice();
      await waitFor(() => expect(tag().textContent).toBe("Unsaved"));
    });
  });
});
