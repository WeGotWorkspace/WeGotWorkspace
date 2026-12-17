/**
 * Step 1 of the YCSV parser (spec §2, Appendix A.2): frontmatter or not, then the
 * CSV bodies. A `---` line separates bodies only outside a quoted CSV field.
 */

export type YcsvBlocks = {
  /** False: the whole file is one CSV body (a plain CSV, §2.4). */
  hasFrontmatter: boolean;
  yaml: string;
  bodies: string[];
  /** The file started with a UTF-8 BOM (stripped here). */
  bom: boolean;
};

const SEPARATOR = /^---[ \t]*$/;
/** Characters a field can follow: the delimiters a YCSV body may use. */
const FIELD_END = new Set([",", ";", "\t"]);

/** Split `text` at line ends (LF or CRLF), keeping track of RFC 4180 quote state. */
function splitBodies(text: string): string[] {
  const bodies: string[] = [];
  let start = 0;
  let quoted = false;
  /** The previous character closed a quoted field: a `"` right after it is an escaped `"`. */
  let justClosed = false;
  let lineStart = 0;
  /** End of a line [lineStart, end). A separator only when we are outside a quoted field. */
  const endLine = (end: number): void => {
    let line = text.slice(lineStart, end);
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (!quoted && SEPARATOR.test(line)) {
      bodies.push(text.slice(start, lineStart));
      start = Math.min(end + 1, text.length);
    }
    lineStart = end + 1;
  };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '"') {
      if (quoted) {
        quoted = false;
        justClosed = true;
      } else if (justClosed || i === lineStart || FIELD_END.has(text[i - 1] as string)) {
        // A quote opens a field only at its start (RFC 4180); `5"` is a literal quote.
        quoted = true;
        justClosed = false;
      }
      continue;
    }
    justClosed = false;
    if (c === "\n") endLine(i);
  }
  // The last line has no line end after it.
  endLine(text.length);
  bodies.push(text.slice(start));
  return bodies;
}

/** A `.csv` (§2.4): one body, never frontmatter, also when the first line is `---`. */
export function csvBlocks(input: string): YcsvBlocks {
  const bom = input.charCodeAt(0) === 0xfeff;
  return { hasFrontmatter: false, yaml: "", bodies: [bom ? input.slice(1) : input], bom };
}

export function splitYcsv(input: string): YcsvBlocks {
  const bom = input.charCodeAt(0) === 0xfeff;
  const text = bom ? input.slice(1) : input;
  const firstEnd = text.indexOf("\n");
  const firstLine = (firstEnd === -1 ? text : text.slice(0, firstEnd)).replace(/\r$/, "");
  if (!SEPARATOR.test(firstLine)) {
    return { hasFrontmatter: false, yaml: "", bodies: [text], bom };
  }
  const rest = firstEnd === -1 ? "" : text.slice(firstEnd + 1);
  // The frontmatter is YAML: it ends at the next `---` line, quotes or not.
  const lines = rest.split("\n");
  let close = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (SEPARATOR.test((lines[i] as string).replace(/\r$/, ""))) {
      close = i;
      break;
    }
  }
  if (close === -1) throw new Error("YCSV: missing frontmatter closing marker");
  const yaml = lines.slice(0, close).join("\n").replace(/\r/g, "");
  const after = lines.slice(close + 1).join("\n");
  return { hasFrontmatter: true, yaml, bodies: splitBodies(after), bom };
}
