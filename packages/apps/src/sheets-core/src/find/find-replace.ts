// #2653: Replace goes through `writeCells`, the path typing in a cell takes: the same undo
// step, the same Yjs write (so peers see it), the same merge rule. All sheets of one
// "Replace all" are one transaction, so one undo step.
import { LOCAL } from "../model/workbook";
import { writeCells, type CellWrite } from "../model/ops";
import { readSnap } from "../grid/snapshot";
import type { Workbook } from "../model/view";
import { compileQuery, type FindMatch, type FindOptions } from "./find";

export type ReplaceResult = {
  /** Cells changed. */
  replaced: number;
  /** Found, but not by their stored text (a formatted number, a formula's result): left alone. */
  skipped: number;
};

/** Replaces `query` in the matched cells. Hidden matches and ones only found by what they show are left alone. */
export function replaceMatches(
  book: Workbook,
  matches: readonly FindMatch[],
  query: string,
  replacement: string,
  options: FindOptions,
): ReplaceResult {
  const compiled = compileQuery(query, options);
  if (!("matcher" in compiled)) return { replaced: 0, skipped: 0 };
  const bySheet = new Map<string, CellWrite[]>();
  let skipped = 0;
  for (const match of matches) {
    if (match.hidden) continue;
    if (!match.replaceable) {
      skipped += 1;
      continue;
    }
    // By id: the matches are from the last render, and rows may have moved since.
    const stored = book.view(match.sheetId)?.rawById(match.rowId, match.colId);
    if (stored === undefined) continue;
    const snap = readSnap(book, match.sheetId);
    const next = snap.toId(compiled.matcher.replace(snap.toFile(stored), replacement));
    if (next === stored) continue;
    const writes = bySheet.get(match.sheetId) ?? [];
    writes.push({ rowId: match.rowId, colId: match.colId, value: next });
    bySheet.set(match.sheetId, writes);
  }
  let replaced = 0;
  book.doc.transact(() => {
    for (const [id, writes] of bySheet) {
      writeCells({ doc: book.doc, id }, writes);
      replaced += writes.length;
    }
  }, LOCAL);
  return { replaced, skipped };
}
