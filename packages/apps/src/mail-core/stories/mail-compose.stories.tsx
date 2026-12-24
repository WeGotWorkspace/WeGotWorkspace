import "@/mail-core/src/mail-workspace.css";
import "@/mail-core/src/mail-list-panel.css";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";
import { MailComposeForm } from "@/mail-core/src/mail-compose-form";
import { MailComposeDialog } from "@/mail-core/src/mail-compose-dialog";
import { MailInlineReply } from "@/mail-core/src/mail-inline-reply";
import { MailRecipientField } from "@/mail-core/src/mail-recipient-field";
import { MailSendButton } from "@/mail-core/src/mail-send-button";
import { MailAttachmentChip } from "@/mail-core/src/mail-attachment-chip";
import { MailPickTimeDialog } from "@/mail-core/src/mail-pick-time-dialog";
import { emptyMailDraft, type MailComposeDraft } from "@/mail-core/src/mail-compose-model";
import type { MailAddress } from "@/lib/models/mail-types";
import { L, mailBootstrap, mailStoryNow } from "./mail-story-shared";

const { accounts, contacts } = mailBootstrap.data;

function FormDemo({ variant }: { variant: "dialog" | "inline" }) {
  const [draft, setDraft] = useState<MailComposeDraft>(() => emptyMailDraft(accounts[0].id));
  return (
    <MailComposeForm
      draft={draft}
      onChange={setDraft}
      accounts={accounts}
      contacts={contacts}
      L={L}
      variant={variant}
    />
  );
}

const meta = {
  title: "Features/Mail/Components/Compose",
  component: MailComposeForm,
  parameters: { layout: "padded" },
  args: {
    draft: emptyMailDraft(accounts[0].id),
    onChange: fn(),
    accounts,
    contacts,
    L,
  },
} satisfies Meta<typeof MailComposeForm>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The full form with From, recipients, subject and body. */
export const Form: Story = { render: () => <FormDemo variant="dialog" /> };

/** The reply box under a thread: no From and no Subject. */
export const InlineForm: Story = { render: () => <FormDemo variant="inline" /> };

function RecipientDemo() {
  const [value, setValue] = useState<MailAddress[]>([]);
  return (
    <MailRecipientField
      label="To"
      value={value}
      onChange={setValue}
      suggestions={contacts}
      removeLabel={L.composeRemoveRecipient}
      invalidMessage={L.composeInvalidRecipient}
    />
  );
}

/** Type an address and press Enter, a comma or a semicolon; suggestions come from contacts. */
export const RecipientField: Story = {
  tags: ["vitest-ci"],
  render: () => <RecipientDemo />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const input = await canvas.findByRole("combobox", { name: "To" });
    await userEvent.type(input, "sam@example.org{Enter}");
    // A known address becomes a chip with the contact's name.
    await expect(await canvas.findByText("Sam de Boer")).toBeInTheDocument();
  },
};

/** Send, with a menu for sending later. */
export const SendButton: Story = {
  render: () => <MailSendButton L={L} now={mailStoryNow} onSend={fn()} onSendLater={fn()} />,
};

/** The dialog form, open. */
export const Dialog: Story = {
  render: () => (
    <MailComposeDialog
      draft={emptyMailDraft(accounts[0].id)}
      accounts={accounts}
      contacts={contacts}
      L={L}
      now={mailStoryNow}
      onChange={fn()}
      onClose={fn()}
      onDiscard={fn()}
      onSend={() => true}
    />
  ),
};

/** The reply box as it sits under a conversation. */
export const InlineReply: Story = {
  render: () => (
    <MailInlineReply
      draft={{ ...emptyMailDraft(accounts[0].id), mode: "reply", to: [contacts[0]] }}
      accounts={accounts}
      contacts={contacts}
      L={L}
      now={mailStoryNow}
      onChange={fn()}
      onDiscard={fn()}
      onPopOut={fn()}
      onSend={() => true}
    />
  ),
};

/** A file on a draft (removable) and in a message (downloadable). */
export const AttachmentChip: Story = {
  render: () => (
    <div className="flex flex-col items-start gap-2">
      <MailAttachmentChip
        attachment={{
          id: "a1",
          name: "Q1-planning-pre-read.pdf",
          sizeBytes: 482_000,
          contentType: "application/pdf",
        }}
        onRemove={fn()}
        removeLabel="Remove Q1-planning-pre-read.pdf"
      />
      <MailAttachmentChip
        attachment={{
          id: "a2",
          name: "invoice.pdf",
          sizeBytes: 91_000,
          contentType: "application/pdf",
        }}
        onOpen={fn()}
        downloadLabel="Download invoice.pdf"
      />
    </div>
  ),
};

/** Date and time for Snooze until… and Send later…. */
export const PickTimeDialog: Story = {
  render: () => (
    <MailPickTimeDialog
      open
      title={L.snoozeUntil}
      confirmLabel={L.snooze}
      cancelLabel="Cancel"
      defaultValue={mailStoryNow}
      onConfirm={fn()}
      onClose={fn()}
    />
  ),
};

const RICH_TEXT_SAMPLE =
  "<p>Hi Noor,</p><p>Thanks for the details. Two things to try:</p>" +
  "<ol><li><p>Open <strong>Settings → Security</strong>.</p></li>" +
  "<li><p>Choose <em>Reset password</em> and follow the link in the email.</p></li></ol>" +
  '<p>More in the <a href="https://help.example.org/reset">help article</a>.</p>' +
  "<blockquote><p>I cannot reset my password since this morning.</p></blockquote>";

function RichTextDemo() {
  const support = accounts.find((account) => account.id === "support") ?? accounts[0];
  const [draft, setDraft] = useState<MailComposeDraft>(() => ({
    ...emptyMailDraft(support.id),
    mode: "reply",
    to: [{ name: "Noor Haddad", email: "noor@customer.example" }],
    subject: "Re: Cannot reset my password",
    html: RICH_TEXT_SAMPLE,
  }));
  return (
    <>
      <MailComposeDialog
        draft={draft}
        accounts={accounts}
        contacts={contacts}
        L={L}
        now={mailStoryNow}
        onChange={setDraft}
        onClose={fn()}
        onDiscard={fn()}
        onSend={() => true}
      />
      <output data-testid="mail-compose-plain-text" hidden>
        {draft.text}
      </output>
    </>
  );
}

/**
 * The body is the suite's rich-text editor (the one Notes and Docs use), with the formatting
 * mail programs keep: bold, italic, lists, quotes and links. Sending carries the HTML and a
 * plain-text part.
 */
export const RichText: Story = {
  tags: ["vitest-ci"],
  render: () => <RichTextDemo />,
  play: async () => {
    const dialog = within(await within(document.body).findByRole("dialog"));
    const body = await dialog.findByRole("textbox", { name: L.composeBodyLabel });
    await expect(body.querySelector("strong")).not.toBeNull();
    await expect(await dialog.findByRole("button", { name: /bold/i })).toBeInTheDocument();
    await userEvent.type(body, " Thanks!");
    const plain = document.querySelector('[data-testid="mail-compose-plain-text"]');
    await expect(plain?.textContent).toContain("Thanks!");
  },
};
