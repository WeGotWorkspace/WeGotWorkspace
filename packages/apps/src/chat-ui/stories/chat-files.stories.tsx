import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { ChatComposer } from "@/chat-ui/src/chat-composer";
import { ChatComposerFileTray } from "@/chat-ui/src/chat-composer-file-tray";
import { ChatFileAccessDialog } from "@/chat-ui/src/chat-file-access-dialog";
import { ChatFileCard } from "@/chat-ui/src/chat-file-card";
import { ChatMessage } from "@/chat-ui/src/chat-message";
import type { ChatFileAccessCheck, ChatFileAccessNode, ChatFileRef } from "@/lib/models/chat-types";
import type { ChatComposerFilePicker } from "@/chat-ui/src/use-chat-composer-files";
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
          "Drive files in Meet chat (#1625). A file is a reference, never a copy. The card is the internal link-preview card, one row high; unavailable shows no name, type or size (a deleted file and a reader without access look the same). The composer has an Attach file button and a tray of cards with a remove button. When someone cannot open a file, sending asks for access: one row for the Team in a Team channel, a row per person in a DM.",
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

export const OpenLinks: Story = {
  name: "Open links",
  render: () => (
    <ChatMessage
      message={{
        ...CHAT_STORY_MESSAGE_PLAIN,
        body: "Docs and Sheets open by file id; other files open in their Drive folder.",
        files: [
          { nodeId: "fn-5", state: "open", name: "Notes.md", size: 2_000 },
          { nodeId: "fn-6", state: "open", name: "Budget.ycsv", size: 4_000 },
          { nodeId: "fn-7", state: "open", name: "Brand.pdf", size: 900_000 },
        ],
      }}
      currentUserId={CHAT_STORY_CURRENT_USER_ID}
    />
  ),
};

const LINKED_ID = `fn-${"a".repeat(32)}`;
const HIDDEN_ID = `fn-${"b".repeat(32)}`;
const fileLink = (id: string) => `${globalThis.location?.origin ?? ""}/docs?id=${id}`;

const ICON_FILES = [
  ["a", "Q4 planning.docx"],
  ["c", "brand-assets.zip"],
  ["d", "Hero shot.png"],
  ["e", "Meeting notes.md"],
  ["f", "Budget.ycsv"],
] as const;
const iconId = (c: string) => `fn-${c.repeat(32)}`;

export const InlineFileIcons: Story = {
  name: "Inline file icons",
  render: () => (
    <ChatMessage
      message={{
        ...CHAT_STORY_MESSAGE_PLAIN,
        body: ICON_FILES.map(
          ([c, name]) =>
            `${name.endsWith(".ycsv") ? "Sheet" : "Doc"}: ${globalThis.location?.origin ?? ""}/${name.endsWith(".ycsv") ? "sheets" : "docs"}?id=${iconId(c)}`,
        ).join("\n\n"),
        files: ICON_FILES.map(([c, name]) => ({
          nodeId: iconId(c),
          state: "open" as const,
          name,
          size: 10_000,
        })),
      }}
      currentUserId={CHAT_STORY_CURRENT_USER_ID}
    />
  ),
};

export const PlainAndIconLinks: Story = {
  name: "Plain link next to an icon link",
  render: () => (
    <ChatMessage
      message={{
        ...CHAT_STORY_MESSAGE_PLAIN,
        body: `Plain: http://www.nu.nl/\n\nFile: ${fileLink(LINKED_ID)}`,
        files: [{ ...FILE_DOC, nodeId: LINKED_ID }],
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
          body: `Can you check ${fileLink(LINKED_ID)} before Friday?`,
          files: [{ ...FILE_DOC, nodeId: LINKED_ID }],
        }}
        currentUserId={CHAT_STORY_CURRENT_USER_ID}
      />
      <ChatMessage
        message={{
          ...CHAT_STORY_MESSAGE_PLAIN,
          id: "msg-no-access",
          body: `Can you check ${fileLink(HIDDEN_ID)} before Friday?`,
          files: [{ nodeId: HIDDEN_ID, state: "unavailable" }],
        }}
        currentUserId={CHAT_STORY_CURRENT_USER_ID}
      />
    </div>
  ),
};

const NODE = (nodeId: string, name: string, size: number): ChatFileAccessNode => ({
  nodeId,
  name,
  type: "application/octet-stream",
  size,
  canGrant: true,
  everyoneCanOpen: true,
});

/** What the access check answers per node, one per state the composer handles. */
const ACCESS: Record<string, ChatFileAccessNode> = {
  open: NODE("fn-1", "Q4 planning.docx", 184_320),
  teamMissing: {
    ...NODE("fn-2", "brand-assets-final-v3.zip", 48_300_000),
    everyoneCanOpen: false,
    team: { groupSlug: "studio", name: "Studio", missing: true },
  },
  refused: { ...NODE("fn-3", "Salaries.xlsx", 22_000), canGrant: false, everyoneCanOpen: false },
};

/** A stand-in for the Drive picker: one button per state. */
function storyPicker(picker: ChatComposerFilePicker) {
  return picker.open ? (
    <div className="flex gap-2 p-2">
      {Object.entries(ACCESS).map(([key, node]) => (
        <button key={key} type="button" onClick={() => picker.onPick(node.nodeId)}>
          Pick {key}
        </button>
      ))}
      <button type="button" onClick={() => picker.onPick("fn-gone")}>
        Pick gone
      </button>
      <button type="button" onClick={picker.onClose}>
        Close
      </button>
    </div>
  ) : null;
}

const checkAccess: ChatFileAccessCheck = async (nodeIds) => ({
  nodes: nodeIds.flatMap((id) => Object.values(ACCESS).filter((node) => node.nodeId === id)),
  notFound: nodeIds.filter((id) => !Object.values(ACCESS).some((node) => node.nodeId === id)),
});

export const ComposerWithFiles: Story = {
  name: "Composer with files",
  render: () => (
    <ChatComposer
      principals={CHAT_STORY_PRINCIPALS}
      onSend={fn()}
      files={{ checkAccess, renderPicker: storyPicker, onNotice: fn() }}
    />
  ),
};

export const FileTray: Story = {
  name: "File tray",
  render: () => <ChatComposerFileTray files={[FILE_DOC, FILE_ZIP]} onRemove={fn()} />,
};

export const ComposerOffline: Story = {
  name: "Composer offline",
  render: () => (
    <ChatComposer
      principals={CHAT_STORY_PRINCIPALS}
      onSend={fn()}
      files={{ checkAccess, disabledReason: "Files need a connection" }}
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
