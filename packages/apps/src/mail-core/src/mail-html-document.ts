/**
 * The document an HTML message is shown in. The sender's markup is untrusted, so the frame that
 * shows it has three independent layers: the `sandbox` attribute (no scripts, no forms, no top
 * navigation), a Content-Security-Policy in the document (no script and no network: allowed remote
 * images arrive as `blob:` URLs the app fetched through the image proxy) and `base target=_blank`
 * so links open outside the frame.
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
  /**
   * `cid:` to a `blob:` URL of that part. A browser cannot load `cid:` itself; the parts are the
   * message's own images, so they show whatever the remote-images setting is.
   */
  inline?: ReadonlyMap<string, string>;
};

/** The id a `cid:` URL names (RFC 2392: URL-encoded, no angle brackets). */
const cidKey = (value: string) => {
  let id = value.trim().replace(/^<|>$/g, "");
  try {
    id = decodeURIComponent(id);
  } catch {
    // Keep it as written.
  }
  return id.toLowerCase();
};

/** `html` with each `cid:` reference the map knows replaced by its URL; others stay as they are. */
export function resolveMailInlineImages(html: string, inline: ReadonlyMap<string, string>): string {
  if (inline.size === 0) return html;
  const urls = new Map([...inline].map(([cid, url]) => [cidKey(cid), url]));
  // Only where an image loads (`src`, `background`, CSS `url()`): a link to a `blob:` URL would
  // open as a page.
  return html.replace(
    /((?<![\w-])(?:src|background)\s*=\s*["']?\s*|url\(\s*["']?\s*)cid:([^"'\s)>]+)/gi,
    (match, prefix: string, id: string) => {
      const url = urls.get(cidKey(id));
      return url ? prefix + url : match;
    },
  );
}

/** A small picture glyph for the tile, as a `data:` URL (the frame's CSP allows those). */
const UNLOADED_GLYPH =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#9a9a96" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/></svg>',
  );

/**
 * Images that will not load in the frame (a remote image held back, a `cid:` part not fetched)
 * get a small picture glyph as their source and are marked, so the frame shows a quiet tile instead of the browser's
 * broken-image icon. Loaded copies (`blob:`) and inline `data:` images stay as they are.
 */
export function markUnloadedMailImages(html: string): string {
  if (!/<img\b/i.test(html)) return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  let changed = false;
  for (const img of Array.from(doc.querySelectorAll("img"))) {
    const src = img.getAttribute("src")?.trim() ?? "";
    if (/^(?:data|blob):/i.test(src) || img.hasAttribute("data-unloaded")) continue;
    // The glyph as the source: the browser draws no broken-image icon for an image that loads.
    img.setAttribute("src", UNLOADED_GLYPH);
    img.removeAttribute("srcset");
    img.setAttribute("data-unloaded", "");
    // Keep the box the sender sized: the glyph's own square ratio would win over `height: auto`.
    const width = Number(img.getAttribute("width"));
    const height = Number(img.getAttribute("height"));
    if (width > 1 && height > 1) {
      img.style.setProperty("aspect-ratio", `${width} / ${height}`);
    }
    changed = true;
  }
  return changed ? doc.head.innerHTML + doc.body.innerHTML : html;
}

/** Attribute value for the iframe `sandbox`: no `allow-scripts`, so nothing the sender wrote runs. */
export const MAIL_FRAME_SANDBOX = "allow-same-origin allow-popups allow-popups-to-escape-sandbox";

export function buildMailHtmlDocument(
  html: string,
  { inline }: MailHtmlDocumentOptions = {},
): string {
  const images = "img-src data: blob: cid:";
  const resolved = markUnloadedMailImages(inline ? resolveMailInlineImages(html, inline) : html);
  // Suite image norm inside the message too: decode off the main thread, load near the viewport.
  // Put first, so they win over the sender's own (the first attribute counts).
  const body = resolved.replace(/<img\b/gi, '<img loading="lazy" decoding="async"');
  const csp = [
    "default-src 'none'",
    "script-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "style-src 'unsafe-inline'",
    "font-src data:",
    images,
  ].join("; ");
  const style = `
    :root { color-scheme: light; }
    html { overflow: hidden; }
    html, body { margin: 0; padding: 0; }
    /* The frame grows to the content: a sender's html/body height of 100% would pin the body to
       the frame's own height, and the frame would never grow past its first guess. A sender's
       own \`!important\` comes later and would win a tie, so this rule weighs more. */
    :root:root, :root:root > body { height: auto !important; min-height: 0 !important; max-height: none !important; }
    body { font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: #1c1c1c; background: #fff;
      overflow-wrap: anywhere; padding: 16px; }
    iframe, object, embed, audio, video, link { display: none !important; }
    img { max-width: 100%; height: auto; }
    img[data-unloaded] { display: inline-block; vertical-align: middle; box-sizing: border-box;
      object-fit: none; object-position: center; background: #f1f1ef !important;
      border-radius: 6px; }
    img[data-unloaded]:not([width]) { width: 3rem; }
    img[data-unloaded]:not([height]) { height: 3rem; }
    img[data-unloaded][width="0"], img[data-unloaded][width="1"],
    img[data-unloaded][height="0"], img[data-unloaded][height="1"] { display: none; }
    table { max-width: 100%; }
    a { color: #1a56db; }
    blockquote { margin: 0 0 0 4px; padding-left: 12px; border-left: 3px solid #d6d6d6; color: #555; }
  `;
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${csp}">` +
    `<meta name="referrer" content="no-referrer"><base target="_blank">` +
    `<style>${style}</style></head><body>${body}</body></html>`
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
