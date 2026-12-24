/**
 * The document an HTML message is shown in. The sender's markup is untrusted, so the frame that
 * shows it has three independent layers: the `sandbox` attribute (no scripts, no forms, no top
 * navigation), a Content-Security-Policy in the document (no script, no network except images
 * the reader allowed) and `base target=_blank` so links open outside the frame.
 */

/** True when the markup would fetch something from the internet (images, CSS images, fonts). */
export function mailHtmlHasRemoteContent(html: string): boolean {
  return (
    /<[^>]+\b(?:src|srcset|background|poster)\s*=\s*["']?\s*(?:https?:)?\/\//i.test(html) ||
    /url\(\s*["']?\s*(?:https?:)?\/\//i.test(html) ||
    /@import\s+(?:url\()?\s*["']?\s*(?:https?:)?\/\//i.test(html)
  );
}

export type MailHtmlDocumentOptions = {
  /** Remote images allowed for this message. Everything else stays blocked either way. */
  allowRemote: boolean;
};

/** Attribute value for the iframe `sandbox`: no `allow-scripts`, so nothing the sender wrote runs. */
export const MAIL_FRAME_SANDBOX = "allow-same-origin allow-popups allow-popups-to-escape-sandbox";

export function buildMailHtmlDocument(
  html: string,
  { allowRemote }: MailHtmlDocumentOptions,
): string {
  const images = allowRemote ? "img-src data: https: cid:;" : "img-src data: cid:;";
  const csp = [
    "default-src 'none'",
    "script-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "style-src 'unsafe-inline'",
    "font-src data:",
    images.replace(/;$/, ""),
  ].join("; ");
  const style = `
    :root { color-scheme: light; }
    html { overflow-x: auto; }
    html, body { margin: 0; padding: 0; }
    body { font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: #1c1c1c; background: #fff;
      overflow-wrap: anywhere; padding: 16px; }
    iframe, object, embed, audio, video, link { display: none !important; }
    img { max-width: 100%; height: auto; }
    table { max-width: 100%; }
    a { color: #1a56db; }
    blockquote { margin: 0 0 0 4px; padding-left: 12px; border-left: 3px solid #d6d6d6; color: #555; }
  `;
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${csp}">` +
    `<meta name="referrer" content="no-referrer"><base target="_blank">` +
    `<style>${style}</style></head><body>${html}</body></html>`
  );
}

/** Elements that load something or run something; a quote keeps none of them. */
const QUOTE_DROPPED =
  "script,style,link,meta,base,iframe,frame,object,embed,img,picture,source,video,audio,svg,form,input,button,textarea,select";

/**
 * The sender's markup made safe to put in the compose editor as a quote: parsed in an inert
 * document (nothing loads, nothing runs), without elements that fetch or run anything and
 * without event or source attributes. The editor's schema then keeps only text structure.
 */
export function mailHtmlForQuote(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll(QUOTE_DROPPED).forEach((element) => element.remove());
  doc.body.querySelectorAll("*").forEach((element) => {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (name !== "href" || /^\s*(?:javascript|data|vbscript):/i.test(attribute.value)) {
        element.removeAttribute(attribute.name);
      }
    }
  });
  return doc.body.innerHTML;
}
