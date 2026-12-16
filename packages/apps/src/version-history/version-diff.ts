import { splitLines } from "@/lib/versions/line-diff";
import { diffKeys } from "@/lib/versions/restore-myers";

/**
 * Diffs for viewing a version (spec § UI behaviour): lines for plain text and
 * words for prose. Built on the Myers diff the restore uses, so no extra library.
 * Red is the older side, green the newer side.
 */

export type LineDiffRow =
  | { op: "equal"; oldNo: number; newNo: number; text: string }
  | { op: "delete"; oldNo: number; text: string }
  | { op: "insert"; newNo: number; text: string };

export type LineDiffSummary = { added: number; removed: number };

/** Line by line, deletions before insertions where a block changed. */
export function diffLines(older: string, newer: string): LineDiffRow[] {
  const a = splitLines(older).map(stripEol);
  const b = splitLines(newer).map(stripEol);
  const rows: LineDiffRow[] = [];
  for (const run of diffKeys(a, b)) {
    for (let i = 0; i < run.len; i += 1) {
      if (run.op === "equal") {
        rows.push({
          op: "equal",
          oldNo: run.a + i + 1,
          newNo: run.b + i + 1,
          text: a[run.a + i] ?? "",
        });
      } else if (run.op === "delete") {
        rows.push({ op: "delete", oldNo: run.a + i + 1, text: a[run.a + i] ?? "" });
      } else {
        rows.push({ op: "insert", newNo: run.b + i + 1, text: b[run.b + i] ?? "" });
      }
    }
  }
  return rows;
}

export function summarizeLines(rows: readonly LineDiffRow[]): LineDiffSummary {
  let added = 0;
  let removed = 0;
  for (const row of rows) {
    if (row.op === "insert") added += 1;
    else if (row.op === "delete") removed += 1;
  }
  return { added, removed };
}

function stripEol(line: string): string {
  return line.endsWith("\r\n") ? line.slice(0, -2) : line.endsWith("\n") ? line.slice(0, -1) : line;
}

/** Words and the whitespace between them, so joining the tokens gives the text back. */
export function wordTokens(text: string): string[] {
  return text.split(/(\s+)/).filter((token) => token !== "");
}

export type WordDiffPart = { op: "equal" | "delete" | "insert"; text: string };

/** Word by word, adjacent tokens of one kind merged. */
export function diffWords(older: string, newer: string): WordDiffPart[] {
  const a = wordTokens(older);
  const b = wordTokens(newer);
  const parts: WordDiffPart[] = [];
  for (const run of diffKeys(a, b)) {
    const tokens =
      run.op === "insert" ? b.slice(run.b, run.b + run.len) : a.slice(run.a, run.a + run.len);
    const text = tokens.join("");
    const last = parts[parts.length - 1];
    if (last && last.op === run.op) last.text += text;
    else parts.push({ op: run.op, text });
  }
  return parts;
}
