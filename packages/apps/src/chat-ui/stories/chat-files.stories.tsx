import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { ChatComposer } from "@/chat-ui/src/chat-composer";
import { ChatFileAccessDialog } from "@/chat-ui/src/chat-file-access-dialog";
import { ChatFileCard } from "@/chat-ui/src/chat-file-card";
import { ChatMessage } from "@/chat-ui/src/chat-message";
import type { ChatFileRef } from "@/lib/models/chat-types";
import { ChatStoryScope } from "@/chat-ui/stories/chat-story-scope";
import {
  CHAT_STORY_CURRENT_USER_ID,
  CHAT_STORY_MESSAGE_PLAIN,
  CHAT_STORY_PRINCIPALS,
} from "@/chat-ui/stories/chat-stories.fixtures";

const FILE_DOC: ChatFileRef = {
  nodeId: "fn-1",
  state: "open",
  name: "Q4 planning.docx",
  size: 184_320,
  href: "#open",
};
const FILE_ZIP: ChatFileRef = {
  nodeId: "fn-2",
  state: "open",
  name: "brand-assets-final-v3.zip",
  size: 48_300_000,
  href: "#open",
};
const FILE_LONG: ChatFileRef = {
  nodeId: "fn-3",
  state: "open",
  name: "Board meeting minutes with the full appendix of supplier quotes (draft 7).pdf",
  size: 2_400_000,
  href: "#open",
};
const FILE_GONE: ChatFileRef = { nodeId: "fn-4", state: "unavailable" };

const meta = {
  title: "UI/Patterns/Chat/Chat Files",
  component: ChatFileCard,
  parameters: {
    layout: "padded",
    docs: {
      description: {
        component:
          "Drive files in Meet chat (#1625). A file is a reference, never a copy. The card is the internal link-preview card, one row high; unavailable shows no name, type or size (a deleted file and a reader without access look the same). The composer has an Attach file button and a tray of cards with a remove button. When someone cannot open a file, sending asks for access: one row for the Team in a Team channel, a row per person (with Same access for everyone) in a DM.",
      },
    },
  },
  decorators: [
    (Story) => (
      <ChatStoryScope className="max-w-xl">
        <Story />
      </ChatStoryScope>
    ),
  ],
} satisfies Meta<typeof ChatFileCard>;

export default meta;
type Story = StoryObj<typeof ChatFileCard>;

export const Open: Story = { args: { file: FILE_DOC } };

export const LongName: Story = { args: { file: FILE_LONG } };

export const Unavailable: Story = { args: { file: FILE_GONE } };

export const RemovableInComposer: Story = {
  name: "Removable (composer)",
  args: { file: FILE_ZIP, onRemove: fn() },
};

export const InAMessage: Story = {
  name: "In a message",
  render: () => (
    <ChatMessage
      message={{
        ...CHAT_STORY_MESSAGE_PLAIN,
        body: "Here are the plans and the assets for Friday.",
        files: [FILE_DOC, FILE_ZIP, FILE_GONE],
      }}
      currentUserId={CHAT_STORY_CURRENT_USER_ID}
    />
  ),
};

export const PastedFileLink: Story = {
  name: "Pasted file link",
  render: () => (
    <div className="flex flex-col gap-4">
      <ChatMessage
        message={{
          ...CHAT_STORY_MESSAGE_PLAIN,
          body: "Can you check https://example.com/docs?id=fn-1 before Friday?",
          files: [{ ...FILE_DOC, href: "https://example.com/docs?id=fn-1" }],
        }}
        currentUserId={CHAT_STORY_CURRENT_USER_ID}
      />
      <ChatMessage
        message={{
          ...CHAT_STORY_MESSAGE_PLAIN,
          id: "msg-no-access",
          body: "Can you check https://example.com/docs?id=fn-9 before Friday?",
          files: [FILE_GONE],
        }}
        currentUserId={CHAT_STORY_CURRENT_USER_ID}
      />
    </div>
  ),
};

export const ComposerWithFiles: Story = {
  name: "Composer with files",
  render: function ComposerHarness() {
    const [files, setFiles] = useState<ChatFileRef[]>([FILE_DOC, FILE_ZIP]);
    return (
      <ChatComposer
        principals={CHAT_STORY_PRINCIPALS}
        onSend={fn()}
        files={{
          files,
          onAttach: () => setFiles((prev) => (prev.length < 3 ? [...prev, FILE_LONG] : prev)),
          onRemove: (nodeId) => setFiles((prev) => prev.filter((file) => file.nodeId !== nodeId)),
        }}
      />
    );
  },
};

export const ComposerOffline: Story = {
  name: "Composer offline",
  render: () => (
    <ChatComposer
      principals={CHAT_STORY_PRINCIPALS}
      onSend={fn()}
      files={{
        files: [],
        onAttach: fn(),
        onRemove: fn(),
        disabledReason: "Files need a connection",
      }}
    />
  ),
};

export const AccessTeamChannel: Story = {
  name: "Access: Team channel",
  render: () => (
    <ChatFileAccessDialog
      open
      fileNames={["Q4 planning.docx"]}
      team={{ name: "Studio" }}
      onCancel={fn()}
      onConfirm={fn()}
    />
  ),
};

export const AccessDirectMessage: Story = {
  name: "Access: direct message",
  render: () => (
    <ChatFileAccessDialog
      open
      fileNames={["Q4 planning.docx", "brand-assets-final-v3.zip"]}
      people={[
        { username: "carol", displayName: "Carol Jansen" },
        { username: "dave", displayName: "Dave de Vries" },
      ]}
      onCancel={fn()}
      onConfirm={fn()}
    />
  ),
};
