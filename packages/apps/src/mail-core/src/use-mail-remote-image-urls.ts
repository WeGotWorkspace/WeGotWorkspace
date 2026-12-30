import { useEffect, useState } from "react";
import type { MailRemoteImage } from "@/lib/models/mail-types";

const NONE: readonly MailRemoteImage[] = [];

/**
 * The signed remote images of a message, each fetched through the proxy into a local URL
 * (`blob:`), once the reader allowed them. An image that fails stays out (blocked by the frame's
 * policy); the URLs are revoked when the message closes or the list changes.
 */
export function useMailRemoteImageUrls(
  images: readonly MailRemoteImage[],
  load: boolean,
  fetchUrl: (proxyUrl: string) => Promise<string>,
): readonly MailRemoteImage[] {
  const [loaded, setLoaded] = useState<readonly MailRemoteImage[]>(NONE);
  useEffect(() => {
    if (!load || images.length === 0) return undefined;
    let live = true;
    const made: string[] = [];
    void Promise.all(
      images.map((image) =>
        fetchUrl(image.proxyUrl).then(
          (local) => (made.push(local), { url: image.url, proxyUrl: local }),
          () => null,
        ),
      ),
    ).then((found) => {
      if (!live) {
        made.forEach((url) => URL.revokeObjectURL(url));
        return;
      }
      setLoaded(found.filter((image) => image !== null));
    });
    return () => {
      live = false;
      made.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [images, load, fetchUrl]);
  return load ? loaded : NONE;
}
