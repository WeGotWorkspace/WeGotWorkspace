import { useEffect, useRef, useState } from "react";
import { useOnReconnect } from "@/hooks/use-connectivity";
import type { MailInlineImage } from "@/lib/models/mail-types";

/**
 * `blob:` URLs of a message's `cid:` images, revoked when the message closes. They are the
 * message's own parts, so they load whatever the remote-images setting is; an image that failed
 * (offline) is fetched again once the connection is back.
 */
export function useMailInlineImages(
  images: readonly MailInlineImage[] | undefined,
  fetchUrl: ((attachmentId: string) => Promise<string>) | undefined,
): ReadonlyMap<string, string> | undefined {
  const [urls, setUrls] = useState<ReadonlyMap<string, string>>();
  const [attempt, setAttempt] = useState(0);
  const onBackOnline = useRef<() => void>(() => undefined);
  // Mail's own reconnect signal (the probe hub), for when `online` never fires.
  useOnReconnect(() => onBackOnline.current());
  useEffect(() => {
    if (!images?.length || !fetchUrl) return;
    let live = true;
    const made: string[] = [];
    let failed = false;
    let backOnline = false;
    const retry = () => setAttempt((n) => n + 1);
    // Back online while a fetch is in flight is remembered; after a failure it retries.
    const onBack = () => (failed ? retry() : (backOnline = true));
    onBackOnline.current = onBack;
    window.addEventListener("online", onBack);
    void Promise.all(
      images.map(({ cid, attachmentId }) =>
        fetchUrl(attachmentId).then(
          (url) => (made.push(url), [cid, url] as const),
          () => null,
        ),
      ),
    ).then((found) => {
      if (!live) {
        made.forEach((url) => URL.revokeObjectURL(url));
        return;
      }
      setUrls(new Map(found.filter((entry) => entry !== null)));
      // A failed fetch (offline) is tried again once connectivity is back.
      failed = found.some((entry) => entry === null);
      if (failed && backOnline) retry();
    });
    return () => {
      live = false;
      window.removeEventListener("online", onBack);
      if (onBackOnline.current === onBack) onBackOnline.current = () => undefined;
      made.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [images, fetchUrl, attempt]);
  return urls;
}
