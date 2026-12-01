import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "@/ui/tooltip";
import { ChatInlineLinkTooltip } from "@/chat-ui/src/chat-inline-link-tooltip";
import { CHAT_INLINE_LINK_ATTR } from "@/chat-ui/src/chat-link-preview-inline";

function renderBody() {
  return render(
    <TooltipProvider>
      <ChatInlineLinkTooltip>
        <p data-testid="paragraph">
          <a href="https://example.org/a" data-testid="anchor">
            <span {...{ [CHAT_INLINE_LINK_ATTR]: "https://example.org/a" }} data-testid="link">
              Title
            </span>
          </a>{" "}
          <span data-testid="text">plain text</span>
        </p>
      </ChatInlineLinkTooltip>
    </TooltipProvider>,
  );
}

describe("ChatInlineLinkTooltip", () => {
  it("shows the URL when the link is hovered", () => {
    renderBody();
    fireEvent.pointerOver(screen.getByTestId("link"));
    expect(screen.getAllByText("example.org/a").length).toBeGreaterThan(0);
  });

  it("shows nothing when the pointer is over text next to the link", () => {
    renderBody();
    fireEvent.pointerOver(screen.getByTestId("text"));
    fireEvent.pointerOver(screen.getByTestId("paragraph"));
    expect(screen.queryByText("example.org/a")).toBeNull();
  });

  it("closes when the pointer moves from the link onto the text", () => {
    renderBody();
    fireEvent.pointerOver(screen.getByTestId("link"));
    fireEvent.pointerOver(screen.getByTestId("paragraph"));
    expect(screen.queryByText("example.org/a")).toBeNull();
  });

  it("shows the URL when the anchor wrapping the link gets focus", () => {
    renderBody();
    fireEvent.focus(screen.getByTestId("anchor"));
    expect(screen.getAllByText("example.org/a").length).toBeGreaterThan(0);
  });
});
