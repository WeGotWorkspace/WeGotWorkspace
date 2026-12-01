import { useCallback, useEffect, useRef, useState } from "react";
import { extractChatUrls } from "@/lib/meetings/meet-chat-urls";
import type {
  ChatLinkPreview as ChatLinkPreviewModel,
  ChatLinkPreviewRequest,
} from "@/lib/models/chat-types";

/** At most this many outside-link cards ride on one message (the server takes 3 ids). */
export const CHAT_COMPOSER_MAX_LINK_PREVIEWS = 3;

/** A link to this app itself: internal links resolve on the client, never through the server fetch. */
function isOwnOriginUrl(url: string): boolean {
  try {
    return new URL(url).origin === globalThis.location?.origin;
  } catch {
    return true;
  }
}

/** The first outside `http`/`https` link in pasted text, or null. */
export function firstPastedOutsideUrl(text: string): string | null {
  return extractChatUrls(text).find((url) => !isOwnOriginUrl(url)) ?? null;
}

export type ChatComposerLinkPreviews = {
  /** Cards that came back and were not removed, in paste order. */
  previews: readonly ChatLinkPreviewModel[];
  /** Pasted text: asks for a preview of its first outside link. */
  onPasteText: (text: string) => void;
  remove: (url: string) => void;
  /**
   * Hands the cards to a send and starts over. A preview still loading is dropped:
   * Send never waits for an outside site.
   */
  take: () => ChatLinkPreviewModel[];
};

/**
 * Outside-link previews in the composer (#2492). A paste asks the server once;
 * failures, offline and switched-off previews all just show no card.
 */
export function useChatComposerLinkPreviews(
  request: ChatLinkPreviewRequest | undefined,
  initial: readonly ChatLinkPreviewModel[] = [],
): ChatComposerLinkPreviews {
  const [previews, setPreviews] = useState<ChatLinkPreviewModel[]>(() => [...initial]);
  const previewsRef = useRef(previews);
  previewsRef.current = previews;
  const requestRef = useRef(request);
  requestRef.current = request;
  const pendingRef = useRef(new Map<string, AbortController>());

  const abortPending = useCallback(() => {
    for (const controller of pendingRef.current.values()) controller.abort();
    pendingRef.current.clear();
  }, []);
  useEffect(() => abortPending, [abortPending]);

  const onPasteText = useCallback((text: string) => {
    const ask = requestRef.current;
    if (!ask || !text) return;
    const url = firstPastedOutsideUrl(text);
    if (!url || pendingRef.current.has(url)) return;
    if (previewsRef.current.some((preview) => preview.url === url)) return;
    if (previewsRef.current.length + pendingRef.current.size >= CHAT_COMPOSER_MAX_LINK_PREVIEWS) {
      return;
    }
    const controller = new AbortController();
    pendingRef.current.set(url, controller);
    ask(url, controller.signal).then(
      (preview) => {
        if (controller.signal.aborted) return;
        pendingRef.current.delete(url);
        if (!preview) return;
        setPreviews((current) =>
          current.some((row) => row.url === preview.url) ||
          current.length >= CHAT_COMPOSER_MAX_LINK_PREVIEWS
            ? current
            : [...current, preview],
        );
      },
      () => {
        if (pendingRef.current.get(url) === controller) pendingRef.current.delete(url);
      },
    );
  }, []);

  const remove = useCallback((url: string) => {
    pendingRef.current.get(url)?.abort();
    pendingRef.current.delete(url);
    setPreviews((current) => current.filter((preview) => preview.url !== url));
  }, []);

  const take = useCallback(() => {
    abortPending();
    const taken = previewsRef.current;
    previewsRef.current = [];
    setPreviews([]);
    return taken;
  }, [abortPending]);

  return { previews, onPasteText, remove, take };
}
