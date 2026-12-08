// Links from other spreadsheet files (#2663): the address is kept as text a person can read.
import { safeHref } from "../grid/links";
import { cellText, type SourceCell } from "./import";

/** The label of an ExcelJS hyperlink cell: its text (plain or rich), else the address. */
export function hyperlinkLabel(o: { text?: unknown; hyperlink?: unknown }): string {
  const text = o.text;
  if (typeof text === "string") return text;
  if (text && typeof text === "object" && "richText" in text)
    return (text as { richText: { text: string }[] }).richText.map((p) => p.text).join("");
  return String(o.hyperlink);
}

/**
 * The cell text for a link: a plain URL when the label is the address, else a HYPERLINK
 * formula. A link we do not open (other scheme, a place inside the file) stays its label
 * as text and is reported; undefined when the cell holds no link.
 */
export function importLink(cell: SourceCell, changed: (what: string) => void): string | undefined {
  if (!cell.link || cell.formula) return undefined;
  const href = safeHref(cell.link);
  if (!href) {
    changed("Links were kept as plain text");
    return undefined;
  }
  const label = typeof cell.value === "string" ? cell.value : cellText(cell.value);
  const q = (t: string) => t.replaceAll('"', '""');
  return label === "" || label === href ? href : `=HYPERLINK("${q(href)}","${q(label)}")`;
}
