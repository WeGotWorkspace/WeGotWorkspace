/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ChatMessageList } from "@/chat-ui/src/chat-message-list";
import type { ChatMessage } from "@/lib/models/meet-types";
import { TooltipProvider } from "@/ui/tooltip";
import { MeetChatColumn } from "@/meet-core/src/meet-chat-column";

afterEach(cleanup);

function msg(id: string): ChatMessage {
  return {
    id,
    channelId: "c",
    authorId: "other",
    authorName: "other",
    body: `body ${id}`,
    createdAt: Date.now(),
    reactions: [],
    mentions: [],
    previews: [],
  };
}

describe("inline thread in the chat list", () => {
  it("shows the thread under its own message only", () => {
    render(
      <ChatMessageList
        messages={[msg("a"), msg("b")]}
        currentUserId="me"
        inlineThread={{ messageId: "b", node: <p data-testid="thread">thread of b</p> }}
      />,
    );
    const thread = screen.getByTestId("thread");
    const row = thread.closest("[data-list-item-id]");
    expect(row?.getAttribute("data-list-item-id")).toBe("b");
    expect(screen.getAllByTestId("thread")).toHaveLength(1);
  });

  it("shows no thread when none is open", () => {
    render(<ChatMessageList messages={[msg("a")]} currentUserId="me" inlineThread={null} />);
    expect(screen.queryByTestId("thread")).toBeNull();
  });
});

describe("MeetChatColumn inline thread", () => {
  it("passes the inline thread through to the message list", () => {
    render(
      <TooltipProvider>
        <MeetChatColumn
          messages={[msg("a"), msg("b")]}
          currentUserId="me"
          principals={[]}
          onSend={() => undefined}
          onReact={() => undefined}
          onReply={() => undefined}
          onDelete={() => undefined}
          inlineThread={{ messageId: "b", node: <p data-testid="thread">thread of b</p> }}
        />
      </TooltipProvider>,
    );
    const row = screen.getByTestId("thread").closest("[data-list-item-id]");
    expect(row?.getAttribute("data-list-item-id")).toBe("b");
  });
});
