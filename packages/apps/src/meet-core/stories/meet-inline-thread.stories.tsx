import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { ChatMessageList } from "@/chat-ui/src/chat-message-list";
import { ChatStoryScope } from "@/chat-ui/stories/chat-story-scope";
import {
  THREAD_CURRENT_USER_ID,
  THREAD_PARENT,
  THREAD_PRINCIPALS,
  THREAD_REPLIES,
} from "@/chat-ui/stories/chat-thread-panel.stories.fixtures";
import type { ChatMessage } from "@/lib/models/meet-types";
import { MeetInlineThread } from "@/meet-core/src/meet-inline-thread";

const before: ChatMessage = {
  ...THREAD_PARENT,
  id: "msg-before",
  authorId: "grace.hopper",
  authorName: "Grace Hopper",
  body: "Morning! Anything blocking the release?",
  replyCount: 0,
  createdAt: Date.parse("2026-09-01T08:50:00.000Z"),
} as ChatMessage;
const after: ChatMessage = {
  ...before,
  id: "msg-after",
  authorId: "demo.user",
  authorName: "Demo User",
  body: "Standup moved to 10:15.",
  createdAt: Date.parse("2026-09-01T09:10:00.000Z"),
} as ChatMessage;

const meta = {
  title: "Features/Meet/Inline thread",
  component: MeetInlineThread,
  parameters: { layout: "padded" },
} satisfies Meta<typeof MeetInlineThread>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Setting "Threads: Inline": the replies and a reply field sit under their message. */
export const UnderItsMessage: Story = {
  args: {
    parentId: THREAD_PARENT.id,
    replies: [],
    currentUserId: THREAD_CURRENT_USER_ID,
    mentionPrincipals: THREAD_PRINCIPALS,
  },
  render: () => (
    <ChatStoryScope>
      <div style={{ height: 520 }}>
        <ChatMessageList
          messages={[before, THREAD_PARENT as ChatMessage, after]}
          currentUserId={THREAD_CURRENT_USER_ID}
          inlineThread={{
            messageId: THREAD_PARENT.id,
            node: (
              <MeetInlineThread
                parentId={THREAD_PARENT.id}
                replies={THREAD_REPLIES as ChatMessage[]}
                currentUserId={THREAD_CURRENT_USER_ID}
                mentionPrincipals={THREAD_PRINCIPALS}
                onSendReply={fn()}
                onToggleReaction={fn()}
              />
            ),
          }}
        />
      </div>
    </ChatStoryScope>
  ),
};
