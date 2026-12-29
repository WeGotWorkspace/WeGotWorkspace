import "@/mail-core/src/mail-workspace.css";
import "@/mail-core/src/mail-list-panel.css";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { MailThreadView } from "@/mail-core/src/mail-thread-view";
import { L, mailStoryMyEmails, mailStoryNow, storyThread } from "./mail-story-shared";

const meta = {
  title: "Features/Mail/Components/Thread view",
  component: MailThreadView,
  parameters: { layout: "padded" },
  args: {
    thread: storyThread("t-planning"),
    L,
    myEmails: mailStoryMyEmails,
    now: mailStoryNow,
    onReply: fn(),
    onReplyAll: fn(),
    onForward: fn(),
    onEditDraft: fn(),
  },
} satisfies Meta<typeof MailThreadView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The newest message is open; older ones are one-line rows. Reply answers the conversation. */
export const Conversation: Story = {
  tags: ["vitest-ci"],
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await userEvent.click((await canvas.findAllByRole("button", { name: "Reply" }))[0]);
    await expect(args.onReply).toHaveBeenCalled();
  },
};

/** A message with styled markup is shown in the sandboxed frame. */
export const Newsletter: Story = { args: { thread: storyThread("t-digest") } };

const lunch = storyThread("t-lunch");
const quotingReply = {
  ...lunch,
  messages: lunch.messages.map((message, index, all) =>
    index === all.length - 1
      ? {
          ...message,
          body: [
            "See you there.",
            "On 28 Nov 2026, Sam de Boer wrote:\n> Perfect. I'll book the corner table by the window.\n>\n> On 28 Nov 2026, Alex Morgan wrote:\n> > Yes! 12:30?",
          ],
        }
      : message,
  ),
};

/**
 * The newest message quotes the whole conversation; the thread shows it already, so the quote
 * folds behind Show history, and opens again with it.
 */
export const QuotedHistoryFolds: Story = {
  tags: ["vitest-ci"],
  args: { thread: quotingReply },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByText(/corner table by the window/)).toBeNull();
    await userEvent.click(await canvas.findByRole("button", { name: L.showHistory }));
    await expect(await canvas.findByText(/corner table by the window/)).toBeVisible();
  },
};
