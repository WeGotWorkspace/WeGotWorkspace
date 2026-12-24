import type { ChatLinkPreview } from "@/lib/models/chat-types";

/** Read by the message's link tooltip: the link's full URL. */
export const CHAT_INLINE_LINK_ATTR = "data-chat-inline-link";

/**
 * Compares a pasted URL with a link in the body: lowercase scheme and host, default port
 * dropped, fragment dropped. Not a URL → the trimmed input.
 */
export function normalizeChatPreviewUrl(raw: string): string {
  try {
    const url = new URL(raw.trim());
    url.hash = "";
    return url.href;
  } catch {
    return raw.trim();
  }
}

/** `linear.app` for `https://www.linear.app/method`: the host people recognise. */
export function chatPreviewHost(raw: string): string {
  try {
    return new URL(raw).hostname.replace(/^www\./i, "");
  } catch {
    return raw;
  }
}

/** `linear.app/method` for the tooltip: host and path, no scheme, no trailing slash. */
export function chatPreviewDisplayUrl(raw: string): string {
  try {
    const url = new URL(raw);
    const path = `${url.pathname}${url.search}`.replace(/\/$/, "");
    return `${chatPreviewHost(raw)}${path}`;
  } catch {
    return raw;
  }
}

/**
 * Only plain web links get a card or an inline title. The server only issues
 * previews for these, but a stored message is still never trusted with a
 * `javascript:` or `data:` link.
 */
export function isChatPreviewWebUrl(raw: string): boolean {
  try {
    const { protocol } = new URL(raw);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/** External previews that have a title, keyed by normalized URL. */
export function chatInlinePreviewMap(
  previews: readonly ChatLinkPreview[],
): Map<string, ChatLinkPreview> {
  const map = new Map<string, ChatLinkPreview>();
  for (const preview of previews) {
    if (preview.kind !== "external" || !preview.title?.trim()) continue;
    if (!isChatPreviewWebUrl(preview.url)) continue;
    // `<` / `>` cannot sit in the `<url>` link target below.
    if (/[<>\s]/u.test(preview.url)) continue;
    map.set(normalizeChatPreviewUrl(preview.url), preview);
  }
  return map;
}

const MARKDOWN_LINK_TEXT_SPECIALS = /[\\[\]*_`~<>!|#]/g;

/** The outside site wrote the title: it must stay text, never markdown or HTML. */
export function escapeChatLinkText(text: string): string {
  return text.replace(/\s+/g, " ").trim().replace(MARKDOWN_LINK_TEXT_SPECIALS, "\\$&");
}

const BEFORE_BARE_URL = /[\s([{"'>]|^$/u;
const AFTER_BARE_URL = /^(?:$|[\s.,;:!?)\]}"'])/u;

function insideCode(body: string, index: number): boolean {
  // A fenced block: an odd number of ``` / ~~~ fence lines before this point.
  const fences = body.slice(0, index).match(/^ {0,3}(?:```|~~~)/gmu)?.length ?? 0;
  if (fences % 2 === 1) return true;
  const lineStart = body.lastIndexOf("\n", index - 1) + 1;
  const ticks = body.slice(lineStart, index).split("`").length - 1;
  return ticks % 2 === 1;
}

/**
 * A bare URL that has a preview becomes `[title](url)`, so the reader shows the page title
 * where the URL was. A URL already inside a markdown link, an autolink or inline code is
 * left alone. The stored body never changes; this only feeds the renderer.
 */
export function chatPreviewLinkMarkdown(
  body: string,
  previews: readonly ChatLinkPreview[],
): string {
  const map = chatInlinePreviewMap(previews);
  if (!body || map.size === 0) return body;
  let result = body;
  for (const preview of map.values()) {
    const url = preview.url;
    let from = 0;
    for (;;) {
      const index = result.indexOf(url, from);
      if (index < 0) break;
      const before = result.slice(Math.max(0, index - 1), index);
      const after = result.slice(index + url.length, index + url.length + 1);
      const isLinkTarget = result.slice(Math.max(0, index - 2), index) === "](";
      if (
        isLinkTarget ||
        before === "<" ||
        !BEFORE_BARE_URL.test(before) ||
        !AFTER_BARE_URL.test(after) ||
        insideCode(result, index)
      ) {
        from = index + url.length;
        continue;
      }
      // `<url>`: a `)` or `(` inside the URL cannot end the link early.
      const replacement = `[${escapeChatLinkText(preview.title ?? url)}](<${url}>)`;
      result = `${result.slice(0, index)}${replacement}${result.slice(index + url.length)}`;
      from = index + replacement.length;
    }
  }
  return result;
}
