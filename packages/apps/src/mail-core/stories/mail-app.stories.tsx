import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { createMailAppBootstrap } from "@/lib/api/mock/mail-bootstrap";
import { createLargeMailSeedData } from "@/lib/api/mock/mail-large-seed";
import { MailWorkspace } from "@/mail-core/src/mail-workspace";
import { mailBootstrap, mailStoryNow, mailStoryOperations } from "./mail-story-shared";

const meta: Meta<typeof MailWorkspace> = {
  title: "Features/Mail",
  component: MailWorkspace,
  parameters: { layout: "fullscreen" },
  args: {
    ...mailBootstrap,
    operations: mailStoryOperations,
    now: mailStoryNow,
  },
};

export default meta;
type Story = StoryObj<typeof MailWorkspace>;

/** All inboxes: personal and Team mail in one list, newest first. */
export const Default: Story = {
  tags: ["vitest-ci"],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("Q1 planning: agenda and pre-reads")).toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: "New email" })).toBeInTheDocument();
  },
};

/** Opening a conversation shows it with its older messages folded and marks it read. */
export const ReadAConversation: Story = {
  tags: ["vitest-ci"],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByText("Q1 planning: agenda and pre-reads"));
    await expect(
      await canvas.findByRole("heading", { level: 1, name: "Q1 planning: agenda and pre-reads" }),
    ).toBeInTheDocument();
    await expect(
      canvas.getByRole("button", { name: /Download Q1-planning-pre-read.pdf/ }),
    ).toBeInTheDocument();
    // The older messages are one-line rows until opened.
    await expect(canvas.getAllByRole("button", { expanded: false }).length).toBeGreaterThan(0);
  },
};

/** Archive removes the open conversation from the list and closes it. */
export const ArchiveAConversation: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByText("Invoice 2026-114 for November"));
    // The sidebar has an Archive folder too; the action bar button is the last one.
    await userEvent.click((await canvas.findAllByRole("button", { name: "Archive" })).at(-1)!);
    await waitFor(() =>
      expect(canvas.queryByText("Invoice 2026-114 for November")).not.toBeInTheDocument(),
    );
  },
};

/** Compose opens a New message window; typing an address and pressing Enter makes it a recipient chip. */
export const ComposeAndSend: Story = {
  tags: ["vitest-ci"],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: "New email" }));
    const dialog = await within(document.body).findByRole("dialog");
    // The form loads lazily: the window opens with a loading line first, and on a busy
    // CI runner the form can take seconds to arrive.
    const to = await within(dialog).findByRole("combobox", { name: "To" }, { timeout: 15_000 });
    await userEvent.type(to, "sam@example.org{Enter}");
    // A known address becomes a chip with the contact's name.
    await within(dialog).findByText("Sam de Boer");
    await expect(within(dialog).getByRole("button", { name: "Send" })).toBeInTheDocument();
  },
};

/** The create menu makes a folder at the top of the chosen mailbox and opens it. */
export const NewFolderFromTheCreateMenu: Story = {
  tags: ["vitest-ci"],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: "More ways to compose" }));
    await userEvent.click(
      await within(document.body).findByRole("menuitem", { name: "New folder…" }),
    );
    const dialog = await within(document.body).findByRole("dialog", { name: "New folder" });
    const create = await within(dialog).findByRole("button", { name: "Create" });
    await expect(create).toBeDisabled();
    await userEvent.type(
      await within(dialog).findByRole("textbox", { name: "Name" }),
      "Trip planning",
    );
    await userEvent.click(create);
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    await expect(await canvas.findByRole("heading", { name: "Trip planning" })).toBeInTheDocument();
  },
};

/** Search reads operators: here, mail from one person. */
export const SearchWithOperators: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(await canvas.findByPlaceholderText("Search mail"), "from:priya");
    await waitFor(() =>
      expect(canvas.queryByText("Invoice 2026-114 for November")).not.toBeInTheDocument(),
    );
    await expect(canvas.getByText("Q1 planning: agenda and pre-reads")).toBeInTheDocument();
  },
};

/**
 * The sidebar lists your personal mailbox first, then the mailbox of each of your Teams (one
 * per Team, A to Z). Here the Support Team's inbox is open.
 */
export const TeamInbox: Story = {
  tags: ["vitest-ci"],
  args: { initialView: "mb:support:inbox" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("Cannot reset my password")).toBeInTheDocument();
    const sections = ["Personal", "Design studio", "Support"].map((name) =>
      canvas.getByRole("button", { name }),
    );
    for (let index = 1; index < sections.length; index += 1) {
      await expect(
        sections[index - 1].compareDocumentPosition(sections[index]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  },
};

/** Starred conversations from every account. */
export const Starred: Story = {
  args: { initialView: "starred" },
};

/** Snoozed conversations wait here until their time. */
export const Snoozed: Story = {
  args: { initialView: "snoozed" },
};

/** Drafts: opening one offers to keep writing it. */
export const Drafts: Story = {
  args: { initialView: "mb:me:drafts", initialThreadId: "t-draft" },
};

/** A tag is a view across mailboxes. */
export const TagView: Story = {
  args: { initialView: "tag:finance" },
};

/** Trash: delete here is permanent and asks first. */
export const Trash: Story = {
  args: { initialView: "mb:me:trash", initialThreadId: "t-trash" },
};

/** A conversation opened from a link, with a long thread. */
export const OpenConversation: Story = {
  args: { initialView: "mb:me:inbox", initialThreadId: "t-lunch" },
};

/** An HTML newsletter shows in a sandboxed frame; its remote image stays blocked by default. */
export const HtmlNewsletter: Story = {
  args: { initialView: "mb:me:inbox", initialThreadId: "t-digest" },
};

export const Loading: Story = {
  args: { listLoading: true },
};

export const EmptyMailbox: Story = {
  args: {
    data: { ...mailBootstrap.data, threads: [] },
  },
};

/** One personal account: no account dots, no account menu on Compose. */
export const SingleAccount: Story = {
  args: {
    data: {
      ...mailBootstrap.data,
      accounts: mailBootstrap.data.accounts.slice(0, 1),
      mailboxes: mailBootstrap.data.mailboxes.filter((mailbox) => mailbox.accountId === "me"),
      threads: mailBootstrap.data.threads.filter((thread) => thread.accountId === "me"),
    },
  },
};

/**
 * 20,000 conversations: only the visible rows are in the DOM (shared virtualized list), so
 * scrolling, filtering and searching stay quick.
 */
export const HugeInbox: Story = {
  tags: ["vitest-ci"],
  args: { ...createMailAppBootstrap({ data: createLargeMailSeedData(20_000) }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("Weekly sync #1")).toBeInTheDocument();
    await expect(canvas.queryByText("Weekly sync #19999")).not.toBeInTheDocument();
    await expect(canvas.getAllByRole("heading", { level: 3 }).length).toBeLessThan(100);
  },
};
