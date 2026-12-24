import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/button/src/button";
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
};

/**
 * An HTML message in a sandboxed iframe (`srcdoc`, no scripts, a CSP, links open in a new
 * tab). Remote images follow the setting: never, after asking, or always. The frame grows to
 * its content, so the message scrolls with the conversation, not inside a box.
 */
export function MailHtmlFrame({ html, remoteImages, L }: MailHtmlFrameProps) {
  const [loadedHere, setLoadedHere] = useState(false);
  const hasRemote = useMemo(() => mailHtmlHasRemoteContent(html), [html]);
  const allowRemote = remoteImages === "always" || loadedHere;
  const srcDoc = useMemo(() => buildMailHtmlDocument(html, { allowRemote }), [html, allowRemote]);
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
