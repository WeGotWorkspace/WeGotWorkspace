import { wgwFetch, wgwReadJson } from "@/lib/api/wgw/http";
import type { ChatLinkPreview } from "@/lib/models/chat-types";

/**
 * Outside-link previews (#2492). The server fetches the page once, safely, keeps
 * plain text and a downloaded copy of the image and icon, and answers with a
 * short-lived preview id that the message create takes back as `previewIds`.
 */

/** A preview as the API sends it, on `POST /link-previews` and on `ChatMessage.previews`. */
export type WgwLinkPreview = {
  id?: string;
  url: string;
  title: string;
  description?: string | null;
  siteName?: string | null;
  image?: { id: string; width: number; height: number } | null;
  icon?: { id: string } | null;
};

export function chatLinkPreviewFromWire(row: WgwLinkPreview): ChatLinkPreview {
  return {
    url: row.url,
    kind: "external",
    ...(row.id ? { id: row.id } : {}),
    title: row.title,
    ...(row.description ? { description: row.description } : {}),
    ...(row.siteName ? { siteName: row.siteName } : {}),
    ...(row.image
      ? { image: { id: row.image.id, width: row.image.width, height: row.image.height } }
      : {}),
    ...(row.icon ? { iconId: row.icon.id } : {}),
  };
}

/**
 * Asks for a preview of a pasted outside link. Null when there is nothing to show:
 * no preview (422), switched off by the admin (404), rate-limited (429), or any
 * other failure. A preview is never worth an error in the composer.
 */
export async function requestLinkPreview(
  url: string,
  signal: AbortSignal,
): Promise<ChatLinkPreview | null> {
  try {
    const res = await wgwFetch("/link-previews", {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });
    if (!res.ok) return null;
    return chatLinkPreviewFromWire((await wgwReadJson(res)) as WgwLinkPreview);
  } catch (error) {
    if (signal.aborted) throw error;
    return null;
  }
}

/** Reads a stored preview image or icon (authenticated; the session bearer, not cookies). */
export async function fetchLinkPreviewImage(id: string, signal?: AbortSignal): Promise<Blob> {
  const res = await wgwFetch(`/link-previews/images/${encodeURIComponent(id)}`, { signal });
  if (!res.ok) {
    throw new Error(`GET /link-previews/images failed (${res.status})`);
  }
  return res.blob();
}
