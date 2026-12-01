import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { ChatComposer } from "@/chat-ui/src/chat-composer";
import { ChatComposerImageTray } from "@/chat-ui/src/chat-composer-image-tray";
import { ChatMessage } from "@/chat-ui/src/chat-message";
import { ChatImageLoaderProvider, ChatMessageImages } from "@/chat-ui/src/chat-message-images";
import {
  loadMockChatImage,
  MOCK_CHAT_IMAGE_UNAVAILABLE,
  mockChatImageFixture,
  storeMockChatImage,
} from "@/lib/api/mock/meet-chat-images";
import type {
  ChatImageUploader,
  ChatMessage as ChatMessageModel,
  ChatSendPayload,
} from "@/lib/models/chat-types";
import { ChatStoryScope } from "@/chat-ui/stories/chat-story-scope";
import {
  CHAT_STORY_CURRENT_USER_ID,
  CHAT_STORY_PRINCIPALS,
} from "@/chat-ui/stories/chat-stories.fixtures";

const meta = {
  title: "UI/Patterns/Chat/Chat Images",
  parameters: {
    layout: "padded",
    docs: {
      description: {
        component:
          "Images in chat: the composer uploads each picked, pasted or dropped image at once; a sent message shows them above its text, which is their caption. Click an image to open it larger.",
      },
    },
  },
  decorators: [
    (Story) => (
      <ChatImageLoaderProvider value={loadMockChatImage}>
        <ChatStoryScope className="flex max-w-xl flex-col gap-3">
          <Story />
        </ChatStoryScope>
      </ChatImageLoaderProvider>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj;

const NOW = Date.UTC(2026, 10, 30, 10, 15);

function imageMessage(
  id: string,
  body: string,
  attachments: ChatMessageModel["attachments"],
): ChatMessageModel {
  return {
    id,
    authorId: "ada.lovelace",
    authorName: "Ada Lovelace",
    body,
    createdAt: NOW,
    reactions: [],
    mentions: [],
    previews: [],
    attachments,
  };
}

/** 1×1 PNG: enough for a real thumbnail in the composer. */
const PIXEL_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const PIXEL_PNG = Uint8Array.from(atob(PIXEL_PNG_BASE64), (char) => char.charCodeAt(0));

function storyImage(name: string): File {
  return new File([PIXEL_PNG], name, { type: "image/png" });
}

export const OneImageWithCaption: Story = {
  name: "One image with caption",
  render: () => (
    <ChatMessage
      message={imageMessage("msg-one", "The new whiteboard layout 👇", [
        mockChatImageFixture(0, "whiteboard.png"),
      ])}
      currentUserId={CHAT_STORY_CURRENT_USER_ID}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const open = await canvas.findByRole("button", { name: "Open whiteboard.png" });
    await waitFor(() => expect(open).toBeEnabled());
  },
};

export const PhotosOnly: Story = {
  name: "Photos without text",
  render: () => (
    <ChatMessage
      message={imageMessage("msg-two", "", [mockChatImageFixture(1), mockChatImageFixture(2)])}
      currentUserId={CHAT_STORY_CURRENT_USER_ID}
    />
  ),
};

export const ManyImages: Story = {
  name: "More than four images",
  render: () => (
    <ChatMessage
      message={imageMessage(
        "msg-many",
        "Offsite photos",
        [0, 1, 2, 3, 4].map((index) => mockChatImageFixture(index)),
      )}
      currentUserId={CHAT_STORY_CURRENT_USER_ID}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("+1")).toBeVisible();
  },
};

/** The grid on its own: three images, the first one wide. */
export const ImageGrid: Story = {
  name: "Image grid",
  render: () => (
    <ChatMessageImages attachments={[0, 1, 2].map((index) => mockChatImageFixture(index))} />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findAllByRole("button", { name: /^Open / })).toHaveLength(3);
  },
};

export const Unavailable: Story = {
  name: "Image unavailable",
  render: () => (
    <ChatMessage
      message={imageMessage("msg-gone", "This one was removed", [MOCK_CHAT_IMAGE_UNAVAILABLE])}
      currentUserId={CHAT_STORY_CURRENT_USER_ID}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("Image unavailable")).toBeVisible();
    await expect(canvas.getByText("This one was removed")).toBeVisible();
  },
};

/** Uploads wait for the Release button, so the tray shows its uploading state. */
function useHeldUploader(): { upload: ChatImageUploader; release: () => void; held: number } {
  const [queue, setQueue] = useState<Array<() => void>>([]);
  const upload: ChatImageUploader = (file) =>
    new Promise((resolve) => {
      setQueue((current) => [...current, () => void storeMockChatImage(file).then(resolve)]);
    });
  return {
    upload,
    held: queue.length,
    release: () => {
      for (const run of queue) run();
      setQueue([]);
    },
  };
}

export const ComposerUploading: Story = {
  name: "Composer: uploading, then send",
  render: function ComposerUploadingHarness() {
    const uploader = useHeldUploader();
    const [sent, setSent] = useState<ChatSendPayload[]>([]);
    return (
      <>
        <ChatComposer
          principals={CHAT_STORY_PRINCIPALS}
          onSend={(payload) => setSent((current) => [...current, payload])}
          images={{ upload: uploader.upload }}
        />
        <button type="button" className="chat-ui__log" onClick={uploader.release}>
          Release {uploader.held} upload(s)
        </button>
        {sent.map((payload, index) => (
          <ChatMessage
            key={index}
            message={imageMessage(`sent-${index}`, payload.body, payload.attachments)}
            currentUserId={CHAT_STORY_CURRENT_USER_ID}
          />
        ))}
      </>
    );
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const input = canvasElement.querySelector<HTMLInputElement>('input[type="file"]')!;
    await userEvent.upload(input, [storyImage("a.png"), storyImage("b.png")]);
    await expect(await canvas.findAllByRole("status")).toHaveLength(2);
    await expect(canvas.getByRole("button", { name: "Send" })).toBeDisabled();
    // Each image is made fit to send first, so the uploads start a moment later.
    await userEvent.click(await canvas.findByRole("button", { name: /Release 2/ }));
    await waitFor(() => expect(canvas.getByRole("button", { name: "Send" })).toBeEnabled());
    await userEvent.click(canvas.getByRole("button", { name: "Send" }));
    await expect(await canvas.findByRole("button", { name: "Open a.png" })).toBeInTheDocument();
  },
};

/** The tray on its own, one image per state: stored, uploading, failed (hover to retry). */
export const ComposerTrayStates: Story = {
  name: "Composer tray: states",
  render: () => (
    <ChatComposerImageTray
      images={(["ready", "uploading", "failed"] as const).map((status, index) => ({
        key: status,
        file: storyImage(`${status}.png`),
        previewUrl: `data:image/png;base64,${PIXEL_PNG_BASE64}`,
        status,
        ...(index === 0 ? { attachment: mockChatImageFixture(0) } : {}),
      }))}
      onRemove={() => undefined}
      onRetry={() => undefined}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("status")).toBeInTheDocument();
    await expect(canvas.getByTitle("Upload failed")).toBeInTheDocument();
  },
};

export const ComposerOffline: Story = {
  name: "Composer: offline",
  render: () => (
    <ChatComposer
      principals={CHAT_STORY_PRINCIPALS}
      onSend={() => undefined}
      images={{ upload: storeMockChatImage, disabledReason: "Images need a connection" }}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("button", { name: "Images need a connection" })).toBeDisabled();
  },
};
