// Links in cells (#2663). A link is never stored as its own kind of value: the file keeps
// plain text, either a URL as it was typed or `=HYPERLINK("url","label")` (YCSV §8.10).
// The grid reads that text to draw and open links.

import { modKey } from "./grid-shared";

const SAFE_SCHEMES = new Set(["http:", "https:", "mailto:", "tel:"]);
const PLAIN_URL = /^(?:https?:\/\/|mailto:|tel:)\S+$/i;
const HYPERLINK = /^=HYPERLINK\(\s*"((?:[^"]|"")*)"\s*(?:,\s*"((?:[^"]|"")*)"\s*)?\)$/i;

/** The URL when it is safe to open (http, https, mailto, tel); null for any other scheme. */
export function safeHref(url: string): string | null {
  const text = url.trim();
  // Control characters and spaces would let a scheme hide ("java\tscript:").
  if (text === "" || [...text].some((ch) => ch <= " " || ch === "\u007f")) return null;
  try {
    const url = new URL(text);
    if (!SAFE_SCHEMES.has(url.protocol)) return null;
    // "https:/x" and "https:x" parse as http(s) but open as a path on this origin.
    if (url.protocol.startsWith("http") && !/^https?:\/\//i.test(text)) return null;
    return text;
  } catch {
    return null;
  }
}

/**
 * The link a cell holds, from its text in file form: a plain URL typed or pasted, or a
 * HYPERLINK formula with a text URL (a URL that is a reference or a computed value is
 * not read: the cell shows the label as plain text).
 */
export function cellLink(raw: string): { href: string; label: string } | null {
  if (raw.charCodeAt(0) === 61) {
    const m = HYPERLINK.exec(raw);
    const href = m ? safeHref(m[1]!.replaceAll('""', '"')) : null;
    const label = m?.[2]?.replaceAll('""', '"');
    return href ? { href, label: label || href } : null;
  }
  const text = raw.trim();
  if (!PLAIN_URL.test(text)) return null;
  const href = safeHref(text);
  return href ? { href, label: href } : null;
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
  if (raw.charCodeAt(0) === 61) return raw; // another formula is left as it is
  if (PLAIN_URL.test(text)) return `=HYPERLINK(${quote(text)})`;
  return `=HYPERLINK("https://"${raw === "" ? "" : `,${quote(raw)}`})`;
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

// The grid captures the pointer on its scroller, so a `click` never reaches the cell. The
// grid arms a link on pointerdown and fires it on pointerup, as one plain click.
let armed: { href: string; x: number; y: number; now: boolean } | null = null;
let pending: { timer: number } | null = null;
const DOUBLE_CLICK_MS = 500;
let lastPress: { cell: HTMLElement; at: number } | null = null;

/** Left button pressed on a link cell: armed when the cell was active or Ctrl/⌘ is held, and the text is hit. */
export function armLink(e: PointerEvent | React.PointerEvent): void {
  armed = null;
  const cell = (e.target as HTMLElement).closest<HTMLElement>("[data-href]");
  // A second press while a plain click waits is a double-click: it edits, it does not open.
  if (pending) {
    window.clearTimeout(pending.timer);
    pending = null;
  }
  // The second press of a double-click is the edit gesture, not a click on the link.
  const now = performance.now();
  const doubled = !!cell && lastPress?.cell === cell && now - lastPress.at < DOUBLE_CLICK_MS;
  lastPress = cell ? { cell, at: now } : null;
  // Touch keeps tap / double-tap / long-press; "Open link" in the cell menu opens there.
  if (!cell || e.pointerType === "touch" || doubled || e.detail > 1) return;
  // Ctrl that is not the platform modifier is a secondary click (Mac Ctrl-click): the menu opens, not the link.
  if (e.button !== 0 || e.shiftKey || e.altKey || (e.ctrlKey && !modKey(e))) return;
  // A merge piece that is not the anchor is never `is-active`: its anchor (data-merge-anchor) is.
  const anchorId = cell.dataset.mergeAnchor;
  const active =
    cell.classList.contains("is-active") ||
    (!!anchorId && !!document.getElementById(anchorId)?.classList.contains("is-active"));
  if (!(modKey(e) || active)) return;
  if (!overText(cell, e.clientX)) return;
  armed = { href: cell.dataset.href!, x: e.clientX, y: e.clientY, now: modKey(e) };
}

/** Pointer released: open the armed link when the pointer did not travel (a click, not a drag). */
export function fireLink(e: PointerEvent | React.PointerEvent): void {
  const a = armed;
  armed = null;
  if (!a || Math.hypot(e.clientX - a.x, e.clientY - a.y) >= 4) return;
  if (a.now) return openLink(a.href);
  // A plain click waits out the double-click interval: a double-click edits the cell instead.
  pending = {
    timer: window.setTimeout(() => {
      pending = null;
      openLink(a.href);
    }, DOUBLE_CLICK_MS),
  };
}

/** Is x over the cell's text? The text is drawn from the cell's left padding (data-text or the link). */
function overText(cell: HTMLElement, x: number): boolean {
  const text = cell.dataset.text ?? cell.textContent ?? "";
  const css = getComputedStyle(cell);
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return true;
  ctx.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
  const rect = cell.getBoundingClientRect();
  const pad = parseFloat(css.paddingLeft) || 0;
  const width = Math.min(ctx.measureText(text).width, cell.clientWidth);
  const inner = rect.width - pad - (parseFloat(css.paddingRight) || 0);
  const align = css.textAlign;
  const shift =
    align === "right" || align === "end"
      ? inner - width
      : align === "center"
        ? (inner - width) / 2
        : 0;
  const left = rect.left + pad + Math.max(0, shift);
  return x >= left && x <= left + width;
}
