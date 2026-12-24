import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { fetchLinkPreviewImage } from "@/lib/api/wgw/link-previews";
import type {
  ChatLinkPreview as ChatLinkPreviewModel,
  ChatLinkPreviewImageLoader,
} from "@/lib/models/chat-types";

const ChatLinkPreviewImageLoaderContext =
  createContext<ChatLinkPreviewImageLoader>(fetchLinkPreviewImage);

/** Where preview images and icons are read from: the authenticated API unless a story says otherwise. */
export const ChatLinkPreviewImageLoaderProvider = ChatLinkPreviewImageLoaderContext.Provider;

/**
 * Blob URLs by image id, kept for the page's life. Ids are content hashes, so a
 * URL never goes stale, and the same icon on many messages is read once.
 */
const blobUrls = new Map<string, Promise<string | null>>();

function loadBlobUrl(load: ChatLinkPreviewImageLoader, id: string): Promise<string | null> {
  let url = blobUrls.get(id);
  if (!url) {
    url = load(id).then(
      (blob) => URL.createObjectURL(blob),
      () => {
        // A pruned image (404) or a network error: no image, and a later render may try again.
        blobUrls.delete(id);
        return null;
      },
    );
    blobUrls.set(id, url);
  }
  return url;
}

function previewImageIds(previews: readonly ChatLinkPreviewModel[]): string[] {
  const ids = new Set<string>();
  for (const preview of previews) {
    if (preview.image?.id && !preview.image.src) ids.add(preview.image.id);
    if (preview.iconId && !preview.iconSrc) ids.add(preview.iconId);
  }
  return [...ids].sort();
}

/**
 * Previews with `image.src` and `iconSrc` filled in from their server ids, so the
 * card and the inline link can use a plain `<img>`. The image API needs the
 * session bearer, which an `<img src>` cannot send. Until an image is read (or
 * when it is gone) the preview shows without it.
 */
export function useChatLinkPreviewSources(
  previews: readonly ChatLinkPreviewModel[],
): readonly ChatLinkPreviewModel[] {
  const load = useContext(ChatLinkPreviewImageLoaderContext);
  const idsKey = previewImageIds(previews).join(",");
  const [urls, setUrls] = useState<Readonly<Record<string, string>>>({});

  useEffect(() => {
    if (!idsKey) return;
    let live = true;
    const ids = idsKey.split(",");
    void Promise.all(ids.map(async (id) => [id, await loadBlobUrl(load, id)] as const)).then(
      (rows) => {
        if (!live) return;
        const next: Record<string, string> = {};
        for (const [id, url] of rows) if (url) next[id] = url;
        setUrls(next);
      },
    );
    return () => {
      live = false;
    };
  }, [idsKey, load]);

  return useMemo(() => {
    if (!idsKey) return previews;
    return previews.map((preview) => {
      const imageSrc = preview.image?.id ? urls[preview.image.id] : undefined;
      const iconSrc = preview.iconId ? urls[preview.iconId] : undefined;
      const { image, ...rest } = preview;
      return {
        ...rest,
        // An image that was not read yet (or is gone) is left out: the card shows text only.
        ...(image?.src
          ? { image }
          : imageSrc && image
            ? { image: { ...image, src: imageSrc } }
            : {}),
        ...(iconSrc ? { iconSrc } : {}),
      };
    });
  }, [idsKey, previews, urls]);
}
