import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/button/src/button";
import type { MailInlineImage } from "@/lib/models/mail-types";
import type { MailRemoteImages } from "@/lib/mail-prefs";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import {
  buildMailHtmlDocument,
  MAIL_FRAME_SANDBOX,
  mailHtmlHasRemoteContent,
} from "@/mail-core/src/mail-html-document";

export type MailHtmlFrameProps = {
  html: string;
  remoteImages: MailRemoteImages;
  L: MailUILabels;
  /** The message's own images its HTML shows by `cid:`, and how to fetch one. */
  inlineImages?: readonly MailInlineImage[];
  inlineImageUrl?: (attachmentId: string) => Promise<string>;
};

/** `blob:` URLs of a message's `cid:` images, revoked when the message closes. */
function useInlineImages(
  images: readonly MailInlineImage[] | undefined,
  fetchUrl: ((attachmentId: string) => Promise<string>) | undefined,
): ReadonlyMap<string, string> | undefined {
  const [urls, setUrls] = useState<ReadonlyMap<string, string>>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!images?.length || !fetchUrl) return;
    let live = true;
    const made: string[] = [];
    const retry = () => setAttempt((n) => n + 1);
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
      // A failed fetch (offline) is tried again once the browser is back online.
      if (found.some((entry) => entry === null)) {
        window.addEventListener("online", retry, { once: true });
      }
    });
    return () => {
      live = false;
      window.removeEventListener("online", retry);
      made.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [images, fetchUrl, attempt]);
  return urls;
}

/**
 * An HTML message in a sandboxed iframe (`srcdoc`, no scripts, a CSP, links open in a new
 * tab). Remote images follow the setting: never, after asking, or always. The frame grows to
 * its content, so the message scrolls with the conversation, not inside a box.
 */
export function MailHtmlFrame({
  html,
  remoteImages,
  L,
  inlineImages,
  inlineImageUrl,
}: MailHtmlFrameProps) {
  const [loadedHere, setLoadedHere] = useState(false);
  const hasRemote = useMemo(() => mailHtmlHasRemoteContent(html), [html]);
  const allowRemote = remoteImages === "always" || loadedHere;
  const inline = useInlineImages(inlineImages, inlineImageUrl);
  const srcDoc = useMemo(
    () => buildMailHtmlDocument(html, { allowRemote, inline }),
    [html, allowRemote, inline],
  );
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    let observer: ResizeObserver | null = null;
    const measure = () => {
      const doc = element.contentDocument;
      if (!doc?.documentElement) return;
      setHeight(Math.ceil(doc.documentElement.scrollHeight));
    };
    const attach = () => {
      measure();
      const body = element.contentDocument?.body;
      if (body && typeof ResizeObserver !== "undefined") {
        observer?.disconnect();
        observer = new ResizeObserver(measure);
        observer.observe(body);
      }
    };
    element.addEventListener("load", attach);
    attach();
    return () => {
      element.removeEventListener("load", attach);
      observer?.disconnect();
    };
  }, [srcDoc]);

  return (
    <div className="mail-html">
      {hasRemote && !allowRemote ? (
        <div className="mail-html__notice" role="status">
          <span>{L.remoteImagesBlocked}</span>
          {remoteImages === "ask" ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              label={L.loadRemoteImages}
              onClick={() => setLoadedHere(true)}
            />
          ) : null}
        </div>
      ) : null}
      <iframe
        ref={frame}
        className="mail-html__frame"
        title={L.htmlBodyTitle}
        sandbox={MAIL_FRAME_SANDBOX}
        referrerPolicy="no-referrer"
        srcDoc={srcDoc}
        style={{ height }}
      />
    </div>
  );
}
