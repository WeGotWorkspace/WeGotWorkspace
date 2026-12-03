import "@/mail-core/src/mail-workspace.css";
import "@/mail-core/src/mail-list-panel.css";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";
import { MailComposeForm } from "@/mail-core/src/mail-compose-form";
import { MailComposeDialog } from "@/mail-core/src/mail-compose-dialog";
import { MailInlineReply } from "@/mail-core/src/mail-inline-reply";
import { MailRecipientField } from "@/mail-core/src/mail-recipient-field";
import { MailSendButton } from "@/mail-core/src/mail-send-button";
import { MailAttachmentChip } from "@/mail-core/src/mail-attachment-chip";
import { MailPickTimeDialog } from "@/mail-core/src/mail-pick-time-dialog";
import { emptyMailDraft, type MailComposeDraft } from "@/mail-core/src/mail-compose-model";
import type { MailAddress, MailDraftRoom } from "@/lib/models/mail-types";
import { L, mailBootstrap, mailStoryNow } from "./mail-story-shared";
import { openStoryDraftRoom } from "./mail-story-room";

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

function SharedDraftDemo() {
  const support = accounts.find((account) => account.id === "support") ?? accounts[0];
  const [draft, setDraft] = useState<MailComposeDraft>(() => ({
    ...emptyMailDraft(support.id),
    to: [{ name: "Noor Haddad", email: "noor@customer.example" }],
    subject: "Re: Cannot reset my password",
    body: "Hi Noor,\n\nThanks for the details.",
  }));
  const [room, setRoom] = useState<MailDraftRoom | null>(null);
  useEffect(() => {
    const opened = openStoryDraftRoom({
      accountId: support.id,
      draftThreadId: "t-support-draft",
      subject: draft.subject,
      body: draft.body,
    });
    setRoom(opened);
    return () => opened.destroy();
    // The room starts from the first draft only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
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
      room={room}
    />
  );
}

/**
 * A draft in the Support inbox that a colleague writes at the same time: the subject and the text
 * are shared (Yjs, the same fields Tasks uses), the header shows who is in, and Priya's caret and
 * words arrive live. Mock room; the real one joins the collab server.
 */
export const SharedDraft: Story = { render: () => <SharedDraftDemo /> };
