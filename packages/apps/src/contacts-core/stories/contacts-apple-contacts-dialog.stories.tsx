import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, userEvent, waitFor } from "storybook/test";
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

type HarnessProps = {
  twoFactorOn?: boolean;
  /** The create call fails like a request that never reached the server. */
  offline?: boolean;
};

function Harness({ twoFactorOn = false, offline = false }: HarnessProps) {
  const [dialog, setDialog] = useState<ContactsAddressBookDialogState>(TEAM_BOOK);
  const [source] = useState<ContactsAppleContactsSource>(() => {
    const passwords = createMockAppPasswordOperations();
    return {
      username: "ada",
      serverUrl: "https://work.example.com",
      readTwoFactorOn: async () => twoFactorOn,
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
