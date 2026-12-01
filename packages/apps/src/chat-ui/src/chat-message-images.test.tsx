import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/ui/tooltip";
import { ChatMessage } from "@/chat-ui/src/chat-message";
import { ChatImageLoaderProvider } from "@/chat-ui/src/chat-message-images";
import { chatUiLabels } from "@/chat-ui/src/chat-labels";
import type { ChatAttachment, ChatMessage as ChatMessageModel } from "@/lib/models/chat-types";

function att(n: number): ChatAttachment {
  return {
    nodeId: `fn-${n.toString(16).padStart(32, "0")}`,
    name: `photo-${n}.png`,
    type: "image/png",
    size: 10,
  };
}

function message(overrides: Partial<ChatMessageModel>): ChatMessageModel {
  return {
    id: "m1",
    authorId: "ada",
    authorName: "Ada",
    body: "",
    createdAt: Date.UTC(2026, 10, 30),
    reactions: [],
    mentions: [],
    previews: [],
    ...overrides,
  };
}

function renderMessage(model: ChatMessageModel, load: (id: string) => Promise<Blob>) {
  return render(
    <TooltipProvider delayDuration={0}>
      <ChatImageLoaderProvider value={load}>
        <ChatMessage message={model} currentUserId="me" />
      </ChatImageLoaderProvider>
    </TooltipProvider>,
  );
}

describe("ChatMessage images", () => {
  beforeEach(() => {
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:test");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it("shows images above the caption", async () => {
    const load = vi.fn(async () => new Blob(["x"], { type: "image/png" }));
    renderMessage(message({ body: "Look", attachments: [att(1)] }), load);

    const open = await screen.findByRole("button", { name: chatUiLabels.imageOpen("photo-1.png") });
    await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
    expect(load).toHaveBeenCalledWith(att(1).nodeId, expect.any(AbortSignal));
    expect(screen.getByText("Look")).toBeTruthy();
  });

  it("shows an unavailable tile and keeps the caption when an image cannot be read", async () => {
    renderMessage(message({ body: "Still here", attachments: [att(1)] }), async () =>
      Promise.reject(new Error("404")),
    );
    expect(await screen.findByText(chatUiLabels.imageUnavailable)).toBeTruthy();
    expect(screen.getByText("Still here")).toBeTruthy();
  });

  it("shows four tiles and a +N count past them; the viewer steps through all", async () => {
    const load = vi.fn(async () => new Blob(["x"], { type: "image/png" }));
    renderMessage(message({ attachments: [1, 2, 3, 4, 5, 6].map(att) }), load);

    expect(await screen.findByText(chatUiLabels.imageMore(2))).toBeTruthy();
    const last = screen.getByRole("button", { name: chatUiLabels.imageOpen("photo-4.png") });
    await waitFor(() => expect((last as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(last);

    expect(await screen.findByText(chatUiLabels.imageCount(4, 6))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: chatUiLabels.imageNext }));
    expect(await screen.findByText(chatUiLabels.imageCount(5, 6))).toBeTruthy();
  });

  it("shows no images on a deleted message", () => {
    const load = vi.fn(async () => new Blob());
    renderMessage(message({ deletedAt: Date.now(), attachments: [att(1)] }), load);
    expect(load).not.toHaveBeenCalled();
    expect(screen.getByText(chatUiLabels.deleted)).toBeTruthy();
  });
});
