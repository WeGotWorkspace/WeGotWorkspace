// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  CHAT_COMPOSER_MAX_LINK_PREVIEWS,
  firstPastedOutsideUrl,
  useChatComposerLinkPreviews,
} from "@/chat-ui/src/use-chat-composer-link-previews";
import type { ChatLinkPreview, ChatLinkPreviewRequest } from "@/lib/models/chat-types";

function preview(url: string): ChatLinkPreview {
  return { url, kind: "external", id: `id-${url}`, title: url };
}

/** A request that answers when the test says so. */
function deferredRequest() {
  const pending = new Map<string, (value: ChatLinkPreview | null) => void>();
  const signals = new Map<string, AbortSignal>();
  const request = vi.fn<ChatLinkPreviewRequest>(
    (url, signal) =>
      new Promise((resolve) => {
        pending.set(url, resolve);
        signals.set(url, signal);
      }),
  );
  return { request, pending, signals };
}

describe("firstPastedOutsideUrl", () => {
  it("finds the first outside link and skips links to this app", () => {
    expect(firstPastedOutsideUrl("see https://a.example/x and https://b.example")).toBe(
      "https://a.example/x",
    );
    expect(firstPastedOutsideUrl(`${location.origin}/docs/1 then https://b.example`)).toBe(
      "https://b.example",
    );
    expect(firstPastedOutsideUrl("no links here")).toBeNull();
  });
});

describe("useChatComposerLinkPreviews", () => {
  it("asks once per pasted link and shows the card that comes back", async () => {
    const { request, pending } = deferredRequest();
    const { result } = renderHook(() => useChatComposerLinkPreviews(request));
    act(() => result.current.onPasteText("https://a.example/x"));
    act(() => result.current.onPasteText("https://a.example/x"));
    expect(request).toHaveBeenCalledTimes(1);
    await act(async () => pending.get("https://a.example/x")?.(preview("https://a.example/x")));
    expect(result.current.previews.map((row) => row.url)).toEqual(["https://a.example/x"]);
  });

  it("shows nothing when there is no preview, and nothing without a request", async () => {
    const { request, pending } = deferredRequest();
    const { result } = renderHook(() => useChatComposerLinkPreviews(request));
    act(() => result.current.onPasteText("https://a.example/x"));
    await act(async () => pending.get("https://a.example/x")?.(null));
    expect(result.current.previews).toEqual([]);

    const none = renderHook(() => useChatComposerLinkPreviews(undefined));
    act(() => none.result.current.onPasteText("https://a.example/x"));
    expect(none.result.current.previews).toEqual([]);
  });

  it("swallows a failed request", async () => {
    const request = vi.fn<ChatLinkPreviewRequest>(() => Promise.reject(new Error("offline")));
    const { result } = renderHook(() => useChatComposerLinkPreviews(request));
    await act(async () => result.current.onPasteText("https://a.example/x"));
    expect(result.current.previews).toEqual([]);
  });

  it(`keeps at most ${CHAT_COMPOSER_MAX_LINK_PREVIEWS} cards`, async () => {
    const { request, pending } = deferredRequest();
    const { result } = renderHook(() => useChatComposerLinkPreviews(request));
    for (const n of [1, 2, 3, 4]) act(() => result.current.onPasteText(`https://a.example/${n}`));
    expect(request).toHaveBeenCalledTimes(CHAT_COMPOSER_MAX_LINK_PREVIEWS);
    await act(async () => {
      for (const [url, resolve] of pending) resolve(preview(url));
    });
    expect(result.current.previews).toHaveLength(CHAT_COMPOSER_MAX_LINK_PREVIEWS);
  });

  it("send takes the cards, drops one still loading, and starts over", async () => {
    const { request, pending, signals } = deferredRequest();
    const { result } = renderHook(() => useChatComposerLinkPreviews(request));
    act(() => result.current.onPasteText("https://a.example/ready"));
    await act(async () =>
      pending.get("https://a.example/ready")?.(preview("https://a.example/ready")),
    );
    act(() => result.current.onPasteText("https://a.example/slow"));

    let taken: ChatLinkPreview[] = [];
    act(() => {
      taken = result.current.take();
    });
    expect(taken.map((row) => row.url)).toEqual(["https://a.example/ready"]);
    expect(signals.get("https://a.example/slow")?.aborted).toBe(true);
    expect(result.current.previews).toEqual([]);

    // The slow answer arriving after the send does not bring the card back.
    await act(async () =>
      pending.get("https://a.example/slow")?.(preview("https://a.example/slow")),
    );
    expect(result.current.previews).toEqual([]);
  });

  it("remove drops the card", async () => {
    const { request, pending } = deferredRequest();
    const { result } = renderHook(() => useChatComposerLinkPreviews(request));
    act(() => result.current.onPasteText("https://a.example/x"));
    await act(async () => pending.get("https://a.example/x")?.(preview("https://a.example/x")));
    act(() => result.current.remove("https://a.example/x"));
    expect(result.current.previews).toEqual([]);
  });
});
