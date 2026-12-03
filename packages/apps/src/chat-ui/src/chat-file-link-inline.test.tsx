import { render, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ChatMessage } from "@/chat-ui/src/chat-message";

const ID = `fn-${"a".repeat(32)}`;
const url = `${window.location.origin}/docs?id=${ID}`;

function message(files: unknown[]) {
  return {
    id: "m1",
    authorId: "bob",
    authorName: "Bob",
    body: `Look at ${url}`,
    createdAt: 1,
    reactions: [],
    mentions: [],
    previews: [],
    files,
  } as never;
}

describe("inline file link", () => {
  it("draws the file name for a reader who can open the file", async () => {
    const { container } = render(
      <ChatMessage
        message={message([{ nodeId: ID, state: "open", name: "Plan.md", size: 1 }])}
        currentUserId="amy"
      />,
    );
    await waitFor(() =>
      expect(container.querySelector(".chat-inline-file__name")?.textContent).toBe("Plan.md"),
    );
  });

  it("leaves the plain link for a reader without access", async () => {
    const { container } = render(
      <ChatMessage message={message([{ nodeId: ID, state: "unavailable" }])} currentUserId="amy" />,
    );
    await waitFor(() => expect(container.querySelector("a")).not.toBeNull());
    expect(container.querySelector(".chat-inline-file__name")).toBeNull();
  });
});

describe("inline file link icon", () => {
  it("shows the extension label on its colour for a docx", async () => {
    const { container } = render(
      <ChatMessage
        message={message([{ nodeId: ID, state: "open", name: "Plan.docx", size: 1 }])}
        currentUserId="amy"
      />,
    );
    await waitFor(() =>
      expect(
        container.querySelector(".chat-inline-file__avatar")?.getAttribute("data-extension"),
      ).toBe("docx"),
    );
    expect(container.querySelector(".chat-inline-file__label")?.textContent).toBe("DOCX");
  });

  it("shows the Docs app icon for a Markdown file", async () => {
    const { container } = render(
      <ChatMessage
        message={message([{ nodeId: ID, state: "open", name: "Notes.md", size: 1 }])}
        currentUserId="amy"
      />,
    );
    await waitFor(() =>
      expect(container.querySelector(".chat-inline-file__avatar")?.getAttribute("data-app")).toBe(
        "docs",
      ),
    );
  });
});
