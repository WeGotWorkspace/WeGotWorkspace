import type { Meta, StoryObj } from "@storybook/react-vite";
import { ChatLinkPreview } from "@/chat-ui/src/chat-link-preview";
import { ChatStoryScope } from "@/chat-ui/stories/chat-story-scope";
import { fn } from "storybook/test";
import {
  CHAT_STORY_PREVIEW_BROKEN,
  CHAT_STORY_PREVIEW_DOCS,
  CHAT_STORY_PREVIEW_EXTERNAL,
  CHAT_STORY_PREVIEW_FILE,
  CHAT_STORY_PREVIEW_LONG,
  CHAT_STORY_PREVIEW_METHOD,
  CHAT_STORY_PREVIEW_NO_ICON,
  CHAT_STORY_PREVIEW_NO_IMAGE,
  CHAT_STORY_PREVIEW_PHISHING,
} from "@/chat-ui/stories/chat-stories.fixtures";

const meta = {
  title: "UI/Patterns/Chat/Chat Link Preview",
  component: ChatLinkPreview,
  parameters: {
    layout: "padded",
    docs: {
      description: {
        component:
          "Internal cards wrap FilePreview / DocsFilePreview. External cards (#2492) show the real domain (the site icon sits on the inline link, not here), the title, one line of description and the page image; icon and image come from our own origin. In the composer the card has a remove button.",
      },
    },
  },
  decorators: [
    (Story) => (
      <ChatStoryScope>
        <Story />
      </ChatStoryScope>
    ),
  ],
} satisfies Meta<typeof ChatLinkPreview>;

export default meta;
type Story = StoryObj<typeof ChatLinkPreview>;

export const InternalDocs: Story = {
  name: "Internal docs",
  args: {
    preview: CHAT_STORY_PREVIEW_DOCS,
  },
};

export const InternalFile: Story = {
  name: "Internal file",
  args: {
    preview: CHAT_STORY_PREVIEW_FILE,
  },
};

export const External: Story = {
  name: "External preview",
  args: {
    preview: CHAT_STORY_PREVIEW_EXTERNAL,
  },
};

export const ExternalWithImage: Story = {
  name: "External: icon, domain and image",
  args: { preview: CHAT_STORY_PREVIEW_METHOD },
};

export const ExternalInComposer: Story = {
  name: "External: in the composer (removable)",
  args: { preview: CHAT_STORY_PREVIEW_METHOD, onRemove: fn() },
};

export const ExternalNoImage: Story = {
  name: "External: no image",
  args: { preview: CHAT_STORY_PREVIEW_NO_IMAGE },
};

export const ExternalNoIcon: Story = {
  name: "External: no icon (link glyph)",
  args: { preview: CHAT_STORY_PREVIEW_NO_ICON },
};

export const ExternalPruned: Story = {
  name: "External: icon and image pruned",
  args: { preview: CHAT_STORY_PREVIEW_BROKEN },
};

/** The site's own title says "Your Bank"; the domain line shows where the link really goes. */
export const ExternalPhishingTitle: Story = {
  name: "External: misleading title, real domain",
  args: { preview: CHAT_STORY_PREVIEW_PHISHING },
};

export const ExternalLongText: Story = {
  name: "External: long title and description",
  args: { preview: CHAT_STORY_PREVIEW_LONG },
};
