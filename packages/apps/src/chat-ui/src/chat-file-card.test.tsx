import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ChatFileCard } from "@/chat-ui/src/chat-file-card";
import { ChatMessage } from "@/chat-ui/src/chat-message";

const open = (nodeId: string, name: string) => ({ nodeId, state: "open" as const, name, size: 10 });

describe("ChatFileCard", () => {
  it("links a Docs file by node id in a new tab", () => {
    render(<ChatFileCard file={open("fn-1", "Plan.md")} currentUserId="amy" />);
    const link = screen.getByRole("link");
    expect(link.getAttribute("href")).toBe("/docs?id=fn-1");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
  });

  it("links a spreadsheet to Sheets", () => {
    render(<ChatFileCard file={open("fn-2", "Budget.ycsv")} currentUserId="amy" />);
    expect(screen.getByRole("link").getAttribute("href")).toBe("/sheets?id=fn-2");
  });

  it("is not a link when the file is unavailable", () => {
    render(<ChatFileCard file={{ nodeId: "fn-3", state: "unavailable" }} />);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("renders one card per file in a message", () => {
    const { container } = render(
      <ChatMessage
        message={{
          id: "m1",
          authorId: "bob",
          authorName: "Bob",
          body: "see",
          createdAt: 1,
          reactions: [],
          mentions: [],
          previews: [],
          files: [open("fn-1", "Plan.md")],
        }}
        currentUserId="amy"
      />,
    );
    expect(container.querySelectorAll(".chat-file-card")).toHaveLength(1);
  });
});
