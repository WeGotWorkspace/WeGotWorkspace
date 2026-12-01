import type { Meta, StoryObj } from "@storybook/react-vite";
import { ChatInlineLinkTooltip } from "@/chat-ui/src/chat-inline-link-tooltip";
import { CHAT_INLINE_LINK_ATTR } from "@/chat-ui/src/chat-link-preview-inline";
import { ChatStoryScope } from "@/chat-ui/stories/chat-story-scope";
import { TooltipProvider } from "@/ui/tooltip";

const meta = {
  title: "UI/Patterns/Chat/Chat Inline Link Tooltip",
  component: ChatInlineLinkTooltip,
  parameters: {
    layout: "padded",
    docs: {
      description: {
        component:
          "Wraps a message body (#2492). Hovering or focusing a previewed inline link shows its real URL with ↗, so a page title can never hide where the link goes. The tooltip mounts only while a link is active.",
      },
    },
  },
  decorators: [
    (Story) => (
      <TooltipProvider>
        <ChatStoryScope>
          <Story />
        </ChatStoryScope>
      </TooltipProvider>
    ),
  ],
} satisfies Meta<typeof ChatInlineLinkTooltip>;

export default meta;
type Story = StoryObj<typeof ChatInlineLinkTooltip>;

/** Hover or Tab to the link: the tooltip shows `studio.example.org/method`. */
export const Default: Story = {
  args: {
    children: (
      <p className="text-sm">
        Read{" "}
        <a href="https://studio.example.org/method" target="_blank" rel="noreferrer noopener">
          <span {...{ [CHAT_INLINE_LINK_ATTR]: "https://studio.example.org/method" }}>
            The Linear Method
          </span>
        </a>{" "}
        first.
      </p>
    ),
  },
};
