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
