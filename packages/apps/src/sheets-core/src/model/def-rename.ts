import type * as Y from "yjs";
import { scan, type Span } from "../formula/tokenize";
import { bookOf, LOCAL, partsOf, sheetsOf } from "./workbook";

/**
 * A renamed definition the cells that use it can follow (the Definitions page asks first):
 * - `name`: a value or a whole list (`korting` → `rate`, `categorieën` → `cats`). Formulas
 *   (`=korting`, `=categorieën.zuivel`) and columns whose `validate.list` names the list.
 * - `key`: one item of a list (`categorieën.zuivel` → `categorieën.dairy`). Formulas, and
 *   dropdown picks (the cell holds the key) in columns whose `validate.list` is that list.
 * Names compare case-insensitively, like everywhere else for defs.
 */
export type DefRename =
  | { kind: "name"; from: string; to: string }
  | { kind: "key"; list: string; from: string; to: string };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function isCall(spans: Span[], i: number): boolean {
  for (let j = i + 1; j < spans.length; j += 1) {
    const span = spans[j];
    if (span?.t === "ws") continue;
    return span?.t === "op" && span.v === "(";
  }
  return false;
}

/** One formula with the rename applied (unchanged text when nothing matched). */
export function renameDefInFormula(src: string, rename: DefRename): string {
  if (!src.startsWith("=")) return src;
  let spans: Span[];
  try {
    spans = scan(src.slice(1));
  } catch {
    return src;
  }
  let changed = false;
  let out = "=";
  spans.forEach((span, i) => {
    if (span.t !== "ident" || span.quoted || span.v.includes("@") || isCall(spans, i)) {
      out += span.raw;
      return;
    }
    const v = span.v;
    let next: string | null = null;
    if (rename.kind === "name") {
      const dot = v.indexOf(".");
      const head = dot < 0 ? v : v.slice(0, dot);
      if (same(head, rename.from)) next = rename.to + (dot < 0 ? "" : v.slice(dot));
    } else if (same(v, `${rename.list}.${rename.from}`)) {
      next = `${rename.list}.${rename.to}`;
    }
    if (next === null) out += span.raw;
    else {
      out += next;
      changed = true;
    }
  });
  return changed ? out : src;
}

type Rest = { validate?: { list?: unknown } } & Record<string, unknown>;

/**
 * Write the spreadsheet's defs and, with `rename`, make the cells follow: one transaction,
 * so one undo step. A sheet with a column named like a renamed value keeps its formulas
 * (there the name means the column, spec §3.4).
 */
export function setBookDefsRenaming(
  doc: Y.Doc,
  defs: Record<string, unknown>,
  rename?: DefRename,
): void {
  doc.transact(() => {
    if (Object.keys(defs).length) bookOf(doc).set("defs", defs);
    else bookOf(doc).delete("defs");
    if (!rename) return;
    const list = rename.kind === "key" ? rename.list : rename.from;
    sheetsOf(doc).forEach((sheet) => {
      const p = partsOf(sheet);
      let shadowed = false;
      const picks = new Set<string>();
      p.colData.forEach((col, colId) => {
        if (rename.kind === "name" && same(String(col.get("ref") ?? ""), rename.from))
          shadowed = true;
        const rest = col.get("rest") as Rest | undefined;
        const source = rest?.validate?.list;
        if (typeof source !== "string" || !same(source, list)) return;
        if (rename.kind === "name")
          col.set("rest", { ...rest, validate: { ...rest?.validate, list: rename.to } });
        else picks.add(colId);
      });
      if (rename.kind === "name" && shadowed) return;
      p.rowData.forEach((cells) => {
        cells.forEach((value, colId) => {
          let next = value;
          if (value.charCodeAt(0) === 61) next = renameDefInFormula(value, rename);
          else if (rename.kind === "key" && picks.has(colId) && same(value.trim(), rename.from))
            next = rename.to;
          if (next !== value) cells.set(colId, next);
        });
      });
    });
  }, LOCAL);
}
