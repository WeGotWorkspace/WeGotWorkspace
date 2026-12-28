import { useEffect, useMemo, useRef, useState } from "react";
import type { MailRemoteImages } from "@/lib/mail-prefs";
import type { MailImageSenders, MailInlineImage, MailRemoteImage } from "@/lib/models/mail-types";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import { buildMailHtmlDocument, MAIL_FRAME_SANDBOX } from "@/mail-core/src/mail-html-document";
import { fetchMailRemoteImage } from "@/lib/api/wgw/mail-image-proxy";
import { rewriteMailRemoteImages } from "@/mail-core/src/mail-remote-images";
import { MailRemoteImagesBanner } from "@/mail-core/src/mail-remote-images-banner";
import { useMailInlineImages } from "@/mail-core/src/use-mail-inline-images";
import { useMailRemoteImageUrls } from "@/mail-core/src/use-mail-remote-image-urls";
import { useMailRemoteImagesChoice } from "@/mail-core/src/use-mail-remote-images-choice";

export type MailHtmlFrameProps = {
  html: string;
  remoteImages: MailRemoteImages;
  L: MailUILabels;
  /** The message, so Load images holds for it for the rest of the session. */
  messageId?: string;
  /** The remote images the server signed, with their proxy URLs. Others never load. */
  images?: readonly MailRemoteImage[];
  /** The sender's address, for Always from this sender. */
  sender?: string;
  imageSenders?: MailImageSenders;
  /** The message's own images its HTML shows by `cid:`, and how to fetch one. */
  inlineImages?: readonly MailInlineImage[];
  inlineImageUrl?: (attachmentId: string) => Promise<string>;
  /** Fetches an allowed image through the proxy, with the session, into a local URL. */
  remoteImageUrl?: (proxyUrl: string) => Promise<string>;
};

const NO_IMAGES: readonly MailRemoteImage[] = [];

/** How long the message waits for its own (`cid:`) images before it shows without them. */
const INLINE_WAIT_MS = 1500;

/**
 * An HTML message in a sandboxed iframe (`srcdoc`, no scripts, a CSP, links open in a new
 * tab). Remote images follow the setting (never, ask, always) and the list of senders whose
 * images always load; allowed images are fetched by the app through the image proxy and shown
 * as `blob:` URLs, so the frame itself never reaches the network. The message's own
 * `cid:` images show as `blob:` URLs whatever that setting is. The frame grows to its content
 * and zooms a too-wide message to fit, so it never scrolls inside a box of its own.
 */
export function MailHtmlFrame({
  html,
  remoteImages,
  L,
  messageId,
  images = NO_IMAGES,
  sender,
  imageSenders,
  inlineImages,
  inlineImageUrl,
  remoteImageUrl = fetchMailRemoteImage,
}: MailHtmlFrameProps) {
  const choice = useMailRemoteImagesChoice({
    html,
    pref: remoteImages,
    messageId,
    images,
    sender,
    imageSenders,
    L,
  });
  const inline = useMailInlineImages(inlineImages, inlineImageUrl);
  const remote = useMailRemoteImageUrls(images, choice.load, remoteImageUrl);
  // The message's own images are local parts: wait briefly for them, so the frame loads once
  // with them instead of loading, then loading again as each arrives.
  const waitsForInline = Boolean(inlineImages?.length && inlineImageUrl);
  const [inlineGaveUp, setInlineGaveUp] = useState(false);
  useEffect(() => {
    if (!waitsForInline) return;
    const timer = setTimeout(() => setInlineGaveUp(true), INLINE_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waitsForInline]);
  const ready = !waitsForInline || inline !== undefined || inlineGaveUp;
  const srcDoc = useMemo(
    () => (ready ? buildMailHtmlDocument(rewriteMailRemoteImages(html, remote), { inline }) : null),
    [ready, html, remote, inline],
  );
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);
  // Shown once the first load is measured: the content fades in at its own height, never as an
  // empty box that then jumps. A later load (images arriving) keeps it shown at its height.
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    let observer: ResizeObserver | null = null;
    const measure = () => {
      const doc = element.contentDocument;
      const root = doc?.documentElement;
      if (!root || !doc.body) return;
      // No scrollbar in the frame: it grows to the message's height, and a message wider than
      // the pane (a fixed 600px newsletter on a phone) is zoomed out to fit instead.
      if (doc.body.style.zoom) doc.body.style.zoom = "";
      const wide = root.scrollWidth;
      const fits = root.clientWidth;
      if (wide > fits + 1) doc.body.style.zoom = String(fits / wide);
      // The content's own height: `scrollHeight` is never less than the frame, so a frame that
      // grew (a narrow pane) would never shrink back when the pane widens.
      setHeight(Math.max(1, Math.ceil(root.getBoundingClientRect().height)));
    };
    let watched: Document | null = null;
    // An image that arrives later (lazy, or a slow server) can change the height without the
    // body's box changing first (a fixed-height wrapper); measure again on each one.
    const onImage = () => measure();
    const attach = () => {
      measure();
      const doc = element.contentDocument;
      const body = doc?.body;
      if (!doc || !body) return;
      if (typeof ResizeObserver !== "undefined") {
        observer?.disconnect();
        observer = new ResizeObserver(measure);
        observer.observe(body);
        observer.observe(doc.documentElement);
      }
      if (watched !== doc) {
        watched?.removeEventListener("load", onImage, true);
        doc.addEventListener("load", onImage, true);
        watched = doc;
      }
    };
    // The message loaded: measured at its height, then shown.
    const loaded = () => {
      attach();
      setShown(true);
    };
    element.addEventListener("load", loaded);
    attach();
    return () => {
      element.removeEventListener("load", loaded);
      watched?.removeEventListener("load", onImage, true);
      observer?.disconnect();
    };
  }, [srcDoc]);

  return (
    <div className="mail-html">
      {choice.banner ? (
        <MailRemoteImagesBanner
          L={L}
          onLoad={choice.loadHere}
          onAlways={choice.alwaysFromSender}
          alwaysOffline={choice.offline}
        />
      ) : null}
      <div className="mail-html__box" data-shown={shown ? "true" : undefined}>
        {shown ? null : (
          <div className="mail-html__placeholder" aria-hidden>
            <span />
            <span />
            <span />
          </div>
        )}
        {srcDoc === null ? null : (
          <iframe
            ref={frame}
            className="mail-html__frame"
            title={L.htmlBodyTitle}
            sandbox={MAIL_FRAME_SANDBOX}
            referrerPolicy="no-referrer"
            srcDoc={srcDoc}
            style={{ height }}
          />
        )}
      </div>
    </div>
  );
}
