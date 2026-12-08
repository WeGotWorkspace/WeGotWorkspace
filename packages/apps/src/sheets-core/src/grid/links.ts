// Links in cells (#2663). A link is never stored as its own kind of value: the file keeps
// plain text, either a URL as it was typed or `=HYPERLINK("url","label")` (YCSV §8.10).
// The grid reads that text to draw and open links.

const SAFE_SCHEMES = new Set(["http:", "https:", "mailto:", "tel:"]);
const PLAIN_URL = /^(?:https?:\/\/|mailto:|tel:)\S+$/i;
const HYPERLINK = /^=HYPERLINK\(\s*"((?:[^"]|"")*)"\s*(?:,\s*"((?:[^"]|"")*)"\s*)?\)$/i;

/** The URL when it is safe to open (http, https, mailto, tel); null for any other scheme. */
export function safeHref(url: string): string | null {
  const text = url.trim();
  // Control characters and spaces would let a scheme hide ("java\tscript:").
  if (text === "" || [...text].some((ch) => ch <= " " || ch === "\u007f")) return null;
  try {
    return SAFE_SCHEMES.has(new URL(text).protocol) ? text : null;
  } catch {
    return null;
  }
}

/**
 * The link a cell holds, from its text in file form: a plain URL typed or pasted, or a
 * HYPERLINK formula with a text URL (a URL that is a reference or a computed value is
 * not read: the cell shows the label as plain text).
 */
export function cellLink(raw: string): { href: string } | null {
  if (raw.charCodeAt(0) === 61) {
    const m = HYPERLINK.exec(raw);
    const href = m ? safeHref(m[1]!.replaceAll('""', '"')) : null;
    return href ? { href } : null;
  }
  const text = raw.trim();
  if (!PLAIN_URL.test(text)) return null;
  const href = safeHref(text);
  return href ? { href } : null;
}

/** Open a link in a new tab, without giving the page access to this one. */
export function openLink(href: string): void {
  window.open(href, "_blank", "noopener,noreferrer");
}

const quote = (text: string) => `"${text.replaceAll('"', '""')}"`;

/**
 * "Insert link": the formula to start editing with. A cell that holds a URL keeps it as the
 * address; other text becomes the label; a cell that already holds a link is left as it is.
 */
export function linkDraft(raw: string): string {
  if (HYPERLINK.test(raw)) return raw;
  const text = raw.trim();
  if (raw.charCodeAt(0) !== 61 && PLAIN_URL.test(text)) return `=HYPERLINK(${quote(text)})`;
  return `=HYPERLINK("https://"${raw === "" || raw.charCodeAt(0) === 61 ? "" : `,${quote(raw)}`})`;
}

/** Ctrl/⌘+K inserts a link, Ctrl/⌘+Enter opens the active cell's. True when the key was ours. */
export function linkKey(
  e: { key: string; shiftKey: boolean; altKey: boolean; preventDefault(): void },
  raw: string,
  startEdit: (mode: "edit", draft: string) => void,
): boolean {
  const key = e.key.toLowerCase();
  const link = key === "enter" ? cellLink(raw) : null;
  if (e.shiftKey || e.altKey || (key !== "k" && !link)) return false;
  e.preventDefault();
  if (link) openLink(link.href);
  else startEdit("edit", linkDraft(raw));
  return true;
}
