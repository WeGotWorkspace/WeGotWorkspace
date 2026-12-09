import type * as Y from "yjs";
import { scan } from "../formula/tokenize";
import { partsOf, sheetsOf } from "./workbook";

/**
 * How many cells use each definition, for the Definitions page ("38 cells"). Keys are
 * lower case: `korting` for a value or a whole list, `categorieën.groente` for one item.
 * A cell counts once per key. It uses a key when
 * - a formula names it (`=korting`, `=categorieën.groente`; naming an item counts for its list too), or
 * - it holds an item (a key, or a plain list's value) in a column whose `validate.list` is
 *   that list (a dropdown pick).
 */
export function defUsage(doc: Y.Doc): Map<string, number> {
  const counts = new Map<string, number>();
  const bump = (keys: Set<string>) => {
    for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  sheetsOf(doc).forEach((sheet) => {
    const p = partsOf(sheet);
    const listOf = new Map<string, string>();
    p.colData.forEach((col, colId) => {
      const rest = col.get("rest") as { validate?: { list?: unknown } } | undefined;
      const list = rest?.validate?.list;
      if (typeof list === "string" && list && !list.startsWith("="))
        listOf.set(colId, list.toLowerCase());
    });
    p.rowData.forEach((cells) => {
      cells.forEach((value, colId) => {
        const keys = new Set<string>();
        if (value.charCodeAt(0) === 61) {
          let spans;
          try {
            spans = scan(value.slice(1));
          } catch {
            return;
          }
          for (const span of spans) {
            if (span.t !== "ident" || span.quoted || span.v.includes("@")) continue;
            const name = span.v.toLowerCase();
            keys.add(name);
            const dot = name.indexOf(".");
            if (dot > 0) keys.add(name.slice(0, dot));
          }
        } else {
          const list = listOf.get(colId);
          if (list && value.trim()) {
            keys.add(list);
            keys.add(`${list}.${value.trim().toLowerCase()}`);
          }
        }
        if (keys.size) bump(keys);
      });
    });
  });
  return counts;
}

/** A defs value as a plain record, `{}` when it is not one. */
export const plainDefs = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
