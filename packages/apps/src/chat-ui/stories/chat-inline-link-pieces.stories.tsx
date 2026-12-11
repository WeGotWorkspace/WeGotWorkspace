import type { Meta, StoryObj } from "@storybook/react-vite";
import { ChatInlineFileName, ChatInlineLinkIcon } from "@/chat-ui/src/chat-inline-link-pieces";
import { ChatStoryScope } from "@/chat-ui/stories/chat-story-scope";
import "@/chat-ui/src/chat-message.css";

const meta = {
  title: "UI/Patterns/Chat/Chat Inline Link Pieces",
  component: ChatInlineFileName,
  parameters: {
    layout: "padded",
    docs: {
      description: {
        component:
          "What a message body draws before a link (#2492, #2787): the file's Drive icon and name before a link to an attached file, the site icon (or a neutral glyph) before a previewed outside link.",
      },
    },
  },
  decorators: [
    (Story) => (
      <ChatStoryScope>
        <div className="chat-message__body">
          <p className="text-editor-prose">
            <Story />
          </p>
        </div>
      </ChatStoryScope>
    ),
  ],
} satisfies Meta<typeof ChatInlineFileName>;

export default meta;
type Story = StoryObj<typeof ChatInlineFileName>;

/** A Docs file, a spreadsheet and a picture. */
export const FileNames: Story = {
  args: { file: { nodeId: "fn-1", state: "open", name: "Launch plan.docx", size: 1 } },
  render: () => (
    <>
      <ChatInlineFileName
        file={{ nodeId: "fn-1", state: "open", name: "Launch plan.docx", size: 1 }}
      />{" "}
      <ChatInlineFileName file={{ nodeId: "fn-2", state: "open", name: "Budget.ycsv", size: 1 }} />{" "}
      <ChatInlineFileName file={{ nodeId: "fn-3", state: "open", name: "photo.png", size: 1 }} />
    </>
  ),
};

/** A site without an icon gets the neutral link glyph. */
export const LinkIcons: Story = {
  args: FileNames.args,
  render: () => (
    <>
      <ChatInlineLinkIcon preview={{ url: "https://example.org", kind: "external" }} />
      Example
    </>
  ),
};
