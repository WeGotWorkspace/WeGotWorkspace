import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, userEvent, waitFor, within } from "storybook/test";
import {
  ContactsAddressBookDialog,
  contactsAddressBookDialogLabelsFrom,
  type ContactsAddressBookDialogState,
} from "@/contacts-core/src/contacts-addressbook-dialog";
import type { ContactsAppleContactsSource } from "@/contacts-core/src/contacts-apple-contacts";
import { defaultContactsLabels } from "@/contacts-core/src/contacts-labels";
import {
  createMockAppPasswordOperations,
  MOCK_ACCOUNT_PASSWORD,
} from "@/lib/api/mock/app-passwords";

const L = defaultContactsLabels;

const TEAM_BOOK: Exclude<ContactsAddressBookDialogState, null> = {
  bookId: "group-design",
  name: "Design",
  mayShare: false,
  isSharee: false,
  shareWith: null,
};

/** What the status tag finds: no password, one that serves the book, or a list that never loads. */
type Existing = "none" | "serving" | "otherOwner" | "loading";

type HarnessProps = {
  existing?: Existing;
  twoFactorOn?: boolean;
  /** The create call fails like a request that never reached the server. */
  offline?: boolean;
};

function Harness({ twoFactorOn = false, offline = false, existing = "none" }: HarnessProps) {
  const [dialog, setDialog] = useState<ContactsAddressBookDialogState>(TEAM_BOOK);
  const [source] = useState<ContactsAppleContactsSource>(() => {
    const passwords = createMockAppPasswordOperations(
      existing === "serving" || existing === "otherOwner"
        ? [
            {
              id: 1,
              name: "Design contacts",
              createdAt: "2026-12-01T08:00:00Z",
              lastUsedAt: null,
              lastUsedClient: null,
              scope:
                existing === "serving"
                  ? { apps: ["contacts"], owner: "group-design", ownerName: "Design" }
                  : { apps: ["contacts"], owner: null, ownerName: null },
              available: true,
            },
          ]
        : [],
    );
    return {
      username: "ada",
      serverUrl: "https://work.example.com",
      readTwoFactorOn: async () => twoFactorOn,
      listAppPasswords: existing === "loading" ? () => new Promise(() => {}) : passwords.list,
      revokeAppPassword: passwords.revoke,
      createAppPassword: offline
        ? async () => {
            throw new TypeError("Failed to fetch");
          }
        : passwords.create,
    };
  });
  return (
    <ContactsAddressBookDialog
      dialog={dialog}
      labels={contactsAddressBookDialogLabelsFrom(L)}
      onClose={() => setDialog(null)}
      appleContacts={source}
    />
  );
}

const meta: Meta<typeof Harness> = {
  title: "Features/Contacts/Apple Contacts dialog",
  component: Harness,
  argTypes: {
    twoFactorOn: { control: "boolean" },
    offline: { control: "boolean" },
    existing: { control: "inline-radio", options: ["none", "serving", "otherOwner", "loading"] },
  },
};

export default meta;
type Story = StoryObj<typeof Harness>;

async function openDialog() {
  await userEvent.click(await screen.findByRole("button", { name: L.appleContactsButton }));
}

async function typePasswordAndCreate(password: string) {
  const field = await screen.findByLabelText(L.appleContactsPasswordLabel);
  await waitFor(() => expect(field).toHaveFocus());
  await userEvent.type(field, password);
  await waitFor(() => expect(field).toHaveValue(password));
  await userEvent.click(screen.getByRole("button", { name: L.appleContactsCreate }));
}

/** The row with no password for the book yet: a red Off tag. */
export const RowStatusOff: Story = {
  tags: ["vitest-ci"],
  play: async () => {
    await expect(await screen.findByText(L.appleContactsStatusOff)).toBeTruthy();
    await expect(screen.getByRole("button", { name: L.appleContactsButton })).toBeTruthy();
  },
};

/** An active password made for this book: a green On tag. */
export const RowStatusOn: Story = {
  tags: ["vitest-ci"],
  args: { existing: "serving" },
  play: async () => {
    await expect(await screen.findByText(L.appleContactsStatusOn)).toBeTruthy();
    // Set up stays: it opens the dialog again, for one more password.
    await expect(screen.getByRole("button", { name: L.appleContactsButton })).toBeTruthy();
  },
};

/** A password for every owner (Access All) does not count: the tag stays red Off. */
export const RowStatusOffForAllOwners: Story = {
  tags: ["vitest-ci"],
  args: { existing: "otherOwner" },
  play: async () => {
    await expect(await screen.findByText(L.appleContactsStatusOff)).toBeTruthy();
    await expect(screen.getByRole("button", { name: L.appleContactsButton })).toBeTruthy();
  },
};

async function openFromOn() {
  await screen.findByText(L.appleContactsStatusOn);
  await userEvent.click(screen.getByRole("button", { name: L.appleContactsButton }));
}

/** On: the dialog opens on the account, the password masked, with the Regenerate icon button. */
export const CredentialsMasked: Story = {
  tags: ["vitest-ci"],
  args: { existing: "serving" },
  play: async () => {
    await openFromOn();
    await expect(
      await screen.findByRole("button", { name: L.appleContactsRegenerateLabel }),
    ).toBeTruthy();
    await expect(
      (screen.getByLabelText(L.appleContactsAppPasswordLabel) as HTMLInputElement).value,
    ).toBe("••••••••••••••••");
  },
};

/** Regenerate asks first: the old password stops working. */
export const RegenerateConfirm: Story = {
  tags: ["vitest-ci"],
  args: { existing: "serving" },
  play: async () => {
    await openFromOn();
    await userEvent.click(
      await screen.findByRole("button", { name: L.appleContactsRegenerateLabel }),
    );
    await expect(await screen.findByText(L.appleContactsRegenerateTitle)).toBeTruthy();
    await expect(screen.getByText(L.appleContactsRegenerateDescription)).toBeTruthy();
  },
};

/** After confirming and giving the account password: the new password, shown once. */
export const AfterRegenerate: Story = {
  tags: ["vitest-ci"],
  args: { existing: "serving" },
  play: async () => {
    await openFromOn();
    await userEvent.click(
      await screen.findByRole("button", { name: L.appleContactsRegenerateLabel }),
    );
    const confirm = await screen.findByRole("alertdialog");
    await userEvent.click(within(confirm).getByRole("button", { name: L.appleContactsRegenerate }));
    await typePasswordAndCreate(MOCK_ACCOUNT_PASSWORD);
    await waitFor(() =>
      expect(
        (screen.getByLabelText(L.appleContactsAppPasswordLabel) as HTMLInputElement).value,
      ).toMatch(/^[a-z]{4} [a-z]{4} [a-z]{4} [a-z]{4}$/),
    );
  },
};

/** While the list loads there is no tag. */
export const RowStatusLoading: Story = {
  tags: ["vitest-ci"],
  args: { existing: "loading" },
  play: async () => {
    await expect(await screen.findByText(L.appleContactsTitle)).toBeTruthy();
    await expect(screen.queryByText(L.appleContactsStatusOff)).toBeNull();
    await expect(screen.queryByText(L.appleContactsStatusOn)).toBeNull();
  },
};

/** Step 1 with two-factor off: the account password. */
export const AskPassword: Story = {
  tags: ["vitest-ci"],
  play: async () => {
    await expect(screen.getByText(L.appleContactsHint)).toBeTruthy();
    await openDialog();
    await expect(await screen.findByLabelText(L.appleContactsPasswordLabel)).toBeTruthy();
    await expect(screen.getByText(L.appleContactsDialogDescription("Design"))).toBeTruthy();
  },
};

/** Step 1 with two-factor on: a code from the authenticator app instead of the password. */
export const AskCode: Story = {
  tags: ["vitest-ci"],
  args: { twoFactorOn: true },
  play: async () => {
    await openDialog();
    await waitFor(() => expect(screen.queryByLabelText(L.appleContactsPasswordLabel)).toBeNull());
    await expect(await screen.findByLabelText("Code")).toBeTruthy();
  },
};

/** Step 2: server, username and password, shown once, with the three steps for the Mac. */
export const ShownOnce: Story = {
  tags: ["vitest-ci"],
  play: async () => {
    await openDialog();
    await typePasswordAndCreate(MOCK_ACCOUNT_PASSWORD);
    await expect(await screen.findByLabelText(L.appleContactsServerLabel)).toBeTruthy();
    await expect(screen.getByLabelText(L.appleContactsUsernameLabel)).toBeTruthy();
    await expect(screen.getByRole("button", { name: "Copy password" })).toBeTruthy();
    await expect(screen.getByText(L.appleContactsStep1)).toBeTruthy();
  },
};

/** A wrong account password stays on step 1 with the message under the field. */
export const WrongPassword: Story = {
  tags: ["vitest-ci"],
  play: async () => {
    await openDialog();
    await typePasswordAndCreate("wrong");
    await expect(await screen.findByText(L.appleContactsWrongPassword)).toBeTruthy();
    await expect(screen.queryByLabelText(L.appleContactsServerLabel)).toBeNull();
  },
};

/** Offline: a line in the dialog, the password stays typed. */
export const Offline: Story = {
  tags: ["vitest-ci"],
  args: { offline: true },
  play: async () => {
    await openDialog();
    await typePasswordAndCreate(MOCK_ACCOUNT_PASSWORD);
    await expect(await screen.findByText(L.appleContactsOffline)).toBeTruthy();
  },
};
