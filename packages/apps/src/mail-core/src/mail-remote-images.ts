import type { MailRemoteImage } from "@/lib/models/mail-types";

/**
 * Remote images of an HTML message load only through the server's image proxy (#401), so the
 * sender never sees the reader's address or when the message was read. The server lists the
 * URLs it signed; exactly those are rewritten here and everything else stays blocked by the
 * frame's Content-Security-Policy, which allows the proxy path and nothing else.
 */

/** The URL the server signs: trimmed, and `//host/x` read as https (`MailRemoteImageUrls`). */
function normaliseUrl(url: string): string {
  const trimmed = url.trim();
  return trimmed.startsWith("//") ? `https:${trimmed}` : trimmed;
}

const URL_ATTRIBUTES = ["src", "background", "poster"] as const;
const CSS_URL = /url\(\s*(["']?)([^"')]*)\1\s*\)/gi;

function rewriteCss(css: string, lookup: (url: string) => string | undefined): string {
  return css.replace(CSS_URL, (match, quote: string, url: string) => {
    const proxied = lookup(url);
    return proxied ? `url(${quote || '"'}${proxied}${quote || '"'})` : match;
  });
}

function rewriteSrcset(value: string, lookup: (url: string) => string | undefined): string {
  return value
    .split(",")
    .map((candidate) => {
      const [url = "", ...descriptor] = candidate.trim().split(/\s+/);
      const proxied = lookup(url);
      return proxied ? [proxied, ...descriptor].join(" ") : candidate.trim();
    })
    .join(", ");
}

/**
 * The sender's markup with each listed remote image pointing at its proxy URL. Parsed in an
 * inert document (nothing loads, nothing runs); URLs not on the list are left as written.
 */
export function rewriteMailRemoteImages(html: string, images: readonly MailRemoteImage[]): string {
  if (images.length === 0) return html;
  const byUrl = new Map(images.map((image) => [image.url, image.proxyUrl]));
  const lookup = (url: string) => byUrl.get(normaliseUrl(url));
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const element of Array.from(doc.querySelectorAll("*"))) {
    for (const name of URL_ATTRIBUTES) {
      const value = element.getAttribute(name);
      const proxied = value === null ? undefined : lookup(value);
      if (proxied) element.setAttribute(name, proxied);
    }
    const srcset = element.getAttribute("srcset");
    if (srcset !== null) element.setAttribute("srcset", rewriteSrcset(srcset, lookup));
    const style = element.getAttribute("style");
    if (style !== null && /url\(/i.test(style)) {
      element.setAttribute("style", rewriteCss(style, lookup));
    }
    if (element.tagName === "STYLE" && element.textContent) {
      element.textContent = rewriteCss(element.textContent, lookup);
    }
  }
  return doc.head.innerHTML + doc.body.innerHTML;
}

/**
 * CSP sources for the proxy: origin and path of each proxy URL (a path source ignores the
 * query), so the frame may load the proxy and not the rest of this site.
 */
export function mailImageProxySources(images: readonly MailRemoteImage[]): string[] {
  const sources = new Set<string>();
  for (const image of images) {
    try {
      const url = new URL(image.proxyUrl);
      if (url.protocol === "http:" || url.protocol === "https:") {
        sources.add(`${url.origin}${url.pathname}`);
      }
    } catch {
      // A relative or broken URL gets no source: the image stays blocked.
    }
  }
  return [...sources];
}
