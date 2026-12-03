import "@/mail-core/src/mail-workspace.css";
import "@/mail-core/src/mail-list-panel.css";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";
import { MailListRow } from "@/mail-core/src/mail-list-row";
import { MailDetailActionBar } from "@/mail-core/src/mail-detail-action-bar";
import { MailSnoozeMenu } from "@/mail-core/src/mail-thread-menus";
import { MailMoveDialog } from "@/mail-core/src/mail-move-dialog";
import { MailFilterMenu } from "@/mail-core/src/mail-filter-menu";
import { NO_MAIL_FILTERS, type MailListFilters } from "@/mail-core/src/mail-list-model";
import {
  L,
  mailBootstrap,
  mailStoryMyEmails,
  mailStoryNow,
  storyThread,
} from "./mail-story-shared";

const { accounts, mailboxes } = mailBootstrap.data;
const inbox = mailboxes.find((mailbox) => mailbox.id === "me:inbox") ?? mailboxes[0];

const meta = {
  title: "Features/Mail/Components/List and actions",
  component: MailListRow,
  parameters: { layout: "padded" },
  args: {
    thread: storyThread("t-planning"),
    L,
    myEmails: mailStoryMyEmails,
    account: null,
    isTouch: false,
    dragging: false,
    onToggleStar: fn(),
    onArchive: fn(),
  },
} satisfies Meta<typeof MailListRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One conversation row: sender names, unread dot, tag and attachment marks, star (a swipe action on touch). */
export const ListRow: Story = {
  tags: ["vitest-ci"],
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText(/Q1 planning/)).toBeVisible();
  },
};

/** In a mixed list the row says which account it belongs to. */
export const ListRowWithAccount: Story = { args: { account: accounts[0] } };

function FilterDemo() {
  const [filters, setFilters] = useState<MailListFilters>(NO_MAIL_FILTERS);
  const [threaded, setThreaded] = useState(true);
  return (
    <MailFilterMenu
      L={L}
      filters={filters}
      threaded={threaded}
      onToggleFilter={(key) => setFilters((prev) => ({ ...prev, [key]: !prev[key] }))}
      onSetThreaded={setThreaded}
    />
  );
}

/** Show (Unread, Starred, With attachments) and List (Conversations, Single messages). */
export const FilterMenu: Story = { render: () => <FilterDemo /> };

// MailListPanel is a slot of the WorkspaceApp shell, not a free-standing component: see Features/Mail.

/** The actions above an open conversation. */
export const DetailActionBar: Story = {
  render: () => (
    <MailDetailActionBar
      thread={storyThread("t-planning")}
      role="inbox"
      L={L}
      now={mailStoryNow}
      onBack={fn()}
      onReply={fn()}
      onReplyAll={fn()}
      onForward={fn()}
      onArchive={fn()}
      onMoveToInbox={fn()}
      onMoveTo={fn()}
      onDelete={fn()}
      onToggleStar={fn()}
      onToggleRead={fn()}
      onSpam={fn()}
      onNotSpam={fn()}
      onSnooze={fn()}
    />
  ),
};

/** Snooze presets and a custom date. */
export const SnoozeMenu: Story = {
  render: () => (
    <MailSnoozeMenu L={L} now={mailStoryNow} snoozed={false} onSnooze={fn()} onPickTime={fn()} />
  ),
};

function MoveDialogDemo() {
  const [folders, setFolders] = useState(() =>
    mailboxes.filter((mailbox) => mailbox.accountId === inbox.accountId),
  );
  return (
    <MailMoveDialog
      open
      L={L}
      mailboxes={folders}
      accountName={accounts.find((account) => account.id === inbox.accountId)?.name ?? ""}
      current={inbox}
      count={1}
      onClose={fn()}
      onMove={fn()}
      onCreateFolder={async (parentId, name) => {
        const made = {
          id: `${inbox.accountId}:f-${name}`,
          accountId: inbox.accountId,
          role: null,
          name,
          parentId,
        };
        setFolders((prev) => [...prev, made]);
        return made;
      }}
    />
  );
}

/** Move to a folder of the same account: open nested folders, go back along the path, make a new folder. */
export const MoveDialog: Story = {
  render: () => <MoveDialogDemo />,
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole("button", { name: /Open Projects/ }));
    await expect(await body.findByRole("option", { name: /Acme/ })).toBeVisible();
  },
};
