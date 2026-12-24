import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { ChatComposer } from "@/chat-ui/src/chat-composer";
import { ChatMentionMenu } from "@/chat-ui/src/chat-mention-menu";
import type { ChatLinkPreview, ChatSendPayload } from "@/lib/models/chat-types";
import { ChatStoryScope } from "@/chat-ui/stories/chat-story-scope";
import {
  CHAT_STORY_PREVIEW_METHOD,
  CHAT_STORY_PREVIEW_NO_IMAGE,
  CHAT_STORY_PRINCIPALS,
} from "@/chat-ui/stories/chat-stories.fixtures";

const meta = {
  title: "UI/Patterns/Chat/Chat Composer",
  component: ChatComposer,
  parameters: {
    layout: "padded",
    docs: {
      description: {
        component:
          "Inline markdown composer (`useTextEditor` + `sheetVariant=inline`) with a compact format bar, Enter to send, and `@` mention typeahead.",
      },
    },
  },
} satisfies Meta<typeof ChatComposer>;

export default meta;
type Story = StoryObj<typeof ChatComposer>;

function ComposerLog({ last }: { last: ChatSendPayload | null }) {
  if (!last) return null;
  return <p className="chat-ui__log">Sent: {last.body}</p>;
}

export const Default: Story = {
  name: "Composing",
  render: function ComposingHarness() {
    const [last, setLast] = useState<ChatSendPayload | null>(null);
    return (
      <ChatStoryScope className="flex max-w-xl flex-col gap-3">
        <ChatComposer principals={CHAT_STORY_PRINCIPALS} onSend={setLast} />
        <ComposerLog last={last} />
      </ChatStoryScope>
    );
  },
};

export const MentionsOpen: Story = {
  name: "Mentions open",
  render: function MentionsOpenHarness() {
    const [last, setLast] = useState<ChatSendPayload | null>(null);
    return (
      <ChatStoryScope className="flex max-w-xl flex-col gap-3">
        <ChatComposer
          initialContent="Can you look at this @Ad"
          principals={CHAT_STORY_PRINCIPALS}
          onSend={setLast}
        />
        <ChatMentionMenu
          principals={CHAT_STORY_PRINCIPALS}
          query="Ad"
          open
          onSelect={() => undefined}
        />
        <ComposerLog last={last} />
      </ChatStoryScope>
    );
  },
};

/** #2492: a pasted outside link shows its card above the text until sent; × drops it. */
export const LinkPreview: Story = {
  name: "Pasted link preview",
  render: function LinkPreviewHarness() {
    const [last, setLast] = useState<ChatSendPayload | null>(null);
    const [previews, setPreviews] = useState<ChatLinkPreview[]>([CHAT_STORY_PREVIEW_METHOD]);
    return (
      <ChatStoryScope className="flex max-w-xl flex-col gap-3">
        <ChatComposer
          principals={CHAT_STORY_PRINCIPALS}
          initialContent="Lees eerst https://studio.example.org/method"
          linkPreviews={previews}
          onRemoveLinkPreview={(url) =>
            setPreviews((current) => current.filter((preview) => preview.url !== url))
          }
          onSend={setLast}
        />
        <ComposerLog last={last} />
      </ChatStoryScope>
    );
  },
};

export const LinkPreviewsTwo: Story = {
  name: "Pasted link previews: two",
  render: function LinkPreviewsTwoHarness() {
    const [previews, setPreviews] = useState<ChatLinkPreview[]>([
      CHAT_STORY_PREVIEW_METHOD,
      CHAT_STORY_PREVIEW_NO_IMAGE,
    ]);
    return (
      <ChatStoryScope className="flex max-w-xl flex-col gap-3">
        <ChatComposer
          principals={CHAT_STORY_PRINCIPALS}
          linkPreviews={previews}
          onRemoveLinkPreview={(url) =>
            setPreviews((current) => current.filter((preview) => preview.url !== url))
          }
          onSend={() => {}}
        />
      </ChatStoryScope>
    );
  },
};
