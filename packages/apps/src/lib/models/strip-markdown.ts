/**
 * Strips markdown syntax to plain text for previews, search, and excerpts.
 *
 * Follows the rules `remove-markdown` 0.8.3 applied with its default options
 * (GFM on, list leaders stripped, image alt text kept, link text kept), so
 * existing previews stay the same. Line breaks are kept; callers collapse
 * whitespace themselves. Autolinks (`<https://…>`) keep their URL.
 */

const HORIZONTAL_RULE = /^ {0,3}((?:-[\t ]*){3,}|(?:_[ \t]*){3,}|(?:\*[ \t]*){3,})(?:\n+|$)/gm;
// eslint-disable-next-line no-control-regex -- control characters end a URL, as in remove-markdown
const AUTOLINK = /<(https?:\/\/[^\s<>\x00-\x1f\x7f]+)>/gi;
const PLACEHOLDER = /\ue000(\d+)\ue001/g;
const HTML_TAG = /<[^>]*>/g;
const SPACED_COMPARISON = /[ \t]<=?(?=\s)/;

/** Replaces autolinks with placeholders so the HTML and emphasis rules leave the URL alone. */
function protectAutolinks(text: string, urls: string[]): string {
  if (text.includes("\ue000") || text.includes("\ue001")) return text;
  return text.replace(AUTOLINK, (_match, url: string) => {
    urls.push(url);
    return `\ue000${urls.length - 1}\ue001`;
  });
}

/** Removes HTML tags but keeps a spaced `<` or `<=` that reads as a comparison. */
function stripHtmlOnce(text: string): string {
  if (!SPACED_COMPARISON.test(text)) return text.replace(HTML_TAG, "");
  const htmlOrComparison = new RegExp(`${SPACED_COMPARISON.source}|${HTML_TAG.source}`, "g");
  return text.replace(htmlOrComparison, (match) => (match.startsWith("<") ? "" : match));
}

/**
 * Repeats until no tag is left, so nested input such as `<scr<b>ipt>` cannot
 * leave a tag behind. remove-markdown made a single pass.
 */
function stripHtml(text: string): string {
  let previous: string;
  let output = text;
  do {
    previous = output;
    output = stripHtmlOnce(output);
  } while (output !== previous);
  return output;
}

export function stripMarkdown(markdown: string): string {
  const urls: string[] = [];
  let output = protectAutolinks(markdown.replace(HORIZONTAL_RULE, ""), urls);

  output = output
    // List leaders.
    .replace(/^([\s\t]*)([*\-+]|\d+\.)\s+/gm, "$1")
    // Setext heading underline after a line.
    .replace(/\n={2,}/g, "\n")
    // Tilde fences.
    .replace(/~{3}.*\n/g, "")
    // Strikethrough.
    .replace(/~~/g, "")
    // Backtick fences keep their content.
    .replace(/```(?:.*)\n([\s\S]*?)```/g, (_match, code: string) => code.trim());

  output = stripHtml(output)
    // Setext heading underline on its own.
    .replace(/^[=-]{2,}\s*$/g, "")
    // Footnotes and reference definitions.
    .replace(/\[\^.+?\](: .*?$)?/g, "")
    .replace(/\s{0,2}\[.*?\]: .*?$/g, "")
    // Images keep their alt text.
    .replace(/!\[(.*?)\][[(].*?[\])]/g, "$1")
    // Inline and reference links keep their text; `]` must be followed directly by `(` or `[`.
    .replace(/\[([\s\S]*?)\][([](.*?)[)\]]/g, "$1")
    // Blockquote markers.
    .replace(/^(\n)?\s{0,3}>\s?/gm, "$1")
    .replace(/^\s{1,2}\[(.*?)\]: (\S+)( ".*?")?\s*$/g, "")
    // ATX headings.
    .replace(/^(\n)?\s{0,}#{1,6}\s*( (.+))? +#+$|^(\n)?\s{0,}#{1,6}\s*( (.+))?$/gm, "$1$3$4$6")
    // `*` emphasis.
    .replace(/([*]+)(\S)(.*?\S)??\1/g, "$2$3")
    // `_` emphasis only at a word boundary, so snake_case stays.
    .replace(/(^|\W)([_]+)(\S)(.*?\S)??\2($|\W)/g, "$1$3$4$5")
    // Single-line fences and inline code.
    .replace(/(`{3,})(.*?)\1/gm, "$2")
    .replace(/`(.+?)`/g, "$1")
    // Single-tilde strikethrough.
    .replace(/~(.*?)~/g, "$1");

  if (urls.length === 0) return output;
  return output.replace(PLACEHOLDER, (_match, index: string) => urls[Number(index)] ?? "");
}
