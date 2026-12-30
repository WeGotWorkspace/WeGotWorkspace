/**
 * The earlier conversation a mail program puts under a reply. The thread shows those messages
 * itself, so a message's own copy folds away behind a button. A forward is never folded: what
 * it carries is not in the thread.
 */

/** Where mail programs start the quoted history (Gmail, Apple Mail, Thunderbird, Outlook, Yahoo). */
const QUOTE_START = [
  "div.gmail_quote",
  "blockquote.gmail_quote",
  ".moz-cite-prefix",
  "#appendonsend",
  "[id^='divRplyFwdMsg']",
  "#mail-editor-reference-message-container",
  ".yahoo_quoted",
  "blockquote[type='cite']",
].join(",");

const FORWARD =
  /forwarded message|original message follows|doorgestuurd bericht|weitergeleitete nachricht|message transféré/i;

/** "On 3 Dec, Sam wrote:", "Op 3 dec. schreef Sam:" and kin in a few languages; ends in a colon. */
const ATTRIBUTION =
  /^\s*(on|op|am|le|el|il|em|den)\b.{4,240}\b(wrote|schreef|schrieb|a écrit|escribió|ha scritto|escreveu|skrev)\b.{0,160}:\s*$/i;
const OUTLOOK_SEPARATOR =
  /^\s*-{2,}\s*(original message|oorspronkelijk bericht|ursprüngliche nachricht)\s*-{2,}\s*$/i;
const OUTLOOK_HEADER = /^\s*(from|van|von|de)\s*:\s*\S/i;

const hasContent = (element: Element) =>
  (element.textContent ?? "").trim().length > 0 || element.querySelector("img") !== null;

/** Removes `node` and everything after it in the document, then wrappers it left empty. */
function cutFrom(node: Element, root: Element) {
  for (let at: Node | null = node; at && at !== root; at = at.parentNode) {
    while (at.nextSibling) at.parentNode?.removeChild(at.nextSibling);
  }
  let parent = node.parentElement;
  node.remove();
  while (parent && parent !== root && !hasContent(parent)) {
    const up: HTMLElement | null = parent.parentElement;
    parent.remove();
    parent = up;
  }
}

/** The quote's start, or the bare blockquote right under an attribution line (our own replies). */
function quoteStart(body: HTMLElement): Element | null {
  const marked = body.querySelector(QUOTE_START);
  if (marked) {
    // Apple's cite blockquote sits under its attribution line: fold that line too.
    const before = marked.previousElementSibling;
    if (before && ATTRIBUTION.test(before.textContent ?? "")) return before;
    return marked;
  }
  const blockquotes = body.querySelectorAll("blockquote");
  const last = blockquotes[blockquotes.length - 1];
  const before = last?.previousElementSibling;
  if (last && before && ATTRIBUTION.test(before.textContent ?? "")) return before;
  return null;
}

export type MailHtmlQuoteSplit = {
  /** The message without the quoted history; the whole markup when there is none. */
  main: string;
  folded: boolean;
};

/** Splits a message's markup at its quoted history; keeps it whole when what is left is empty. */
export function splitMailHtmlQuote(html: string): MailHtmlQuoteSplit {
  if (typeof DOMParser === "undefined") return { main: html, folded: false };
  const doc = new DOMParser().parseFromString(html, "text/html");
  const start = quoteStart(doc.body);
  if (!start || FORWARD.test(start.textContent ?? "")) return { main: html, folded: false };
  cutFrom(start, doc.body);
  if (!hasContent(doc.body)) return { main: html, folded: false };
  return { main: doc.head.innerHTML + doc.body.innerHTML, folded: true };
}

export type MailTextQuoteSplit = {
  main: string[];
  folded: boolean;
};

const isQuoteLine = (line: string) => line.trimStart().startsWith(">");

/**
 * Splits plain-text paragraphs at the quoted history: an attribution line ("On … wrote:"), an
 * Outlook "Original Message" rule or From: header block, or a run of `>` lines to the end.
 */
export function splitMailTextQuote(paragraphs: readonly string[]): MailTextQuoteSplit {
  const lines = paragraphs.flatMap((paragraph, index) =>
    paragraph.split("\n").map((line, at) => ({ index, at, line })),
  );
  const startAt = lines.findIndex(({ line }, position) => {
    if (FORWARD.test(line)) return false;
    if (ATTRIBUTION.test(line) || OUTLOOK_SEPARATOR.test(line)) return true;
    if (
      OUTLOOK_HEADER.test(line) &&
      /^\s*(sent|date|verzonden|datum|gesendet)\s*:/i.test(lines[position + 1]?.line ?? "")
    ) {
      return true;
    }
    // Every line from here on is quoted (or blank).
    return (
      isQuoteLine(line) &&
      lines.slice(position).every((rest) => !rest.line.trim() || isQuoteLine(rest.line))
    );
  });
  if (startAt === -1) return { main: [...paragraphs], folded: false };
  if (lines.slice(startAt).some(({ line }) => FORWARD.test(line))) {
    return { main: [...paragraphs], folded: false };
  }
  const { index, at } = lines[startAt]!;
  const head = paragraphs[index]!.split("\n").slice(0, at).join("\n").trimEnd();
  const main = [...paragraphs.slice(0, index), ...(head ? [head] : [])];
  if (!main.some((paragraph) => paragraph.trim())) return { main: [...paragraphs], folded: false };
  return { main, folded: true };
}
