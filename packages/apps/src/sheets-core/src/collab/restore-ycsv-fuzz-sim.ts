import * as Y from "yjs";
import type { ShapeSim } from "@/lib/versions/restore-fuzz";
import { chance, int, pick, weighted } from "@/lib/versions/restore-fuzz-rng";
import { VERSION_RESTORE_ORIGIN } from "@/lib/versions/types";
import { docToText } from "../model/file";
import { deleteRows, insertRows, moveRows, writeCells } from "../model/ops";
import { resolveOrder } from "../model/order";
import { partsOf, sheetIds, sheetsOf } from "../model/workbook";
import { restoreWorkbookToText } from "./restore-ycsv";
import { seedYcsv } from "./shape";

/**
 * The Sheets shape of the restore fuzz (test support, ported from the restore spike): the
 * app's own `writeCells`, `insertRows`, `deleteRows` and `moveRows` on the real layout.
 */
const wordsIn = (content: string): string[] => content.match(/[a-ds]x[0-9]+/g) ?? [];

function firstSheet(doc: Y.Doc) {
  const id = sheetIds(doc)[0] as string;
  return { ref: { doc, id }, parts: partsOf(sheetsOf(doc).get(id) as Y.Map<unknown>) };
}

export const sheetsSim: ShapeSim = {
  name: "sheets",
  initial(rng, tok) {
    const lines = ["---", "ycsv_version: 1", "---", "a,b,c,d"];
    for (let r = int(rng, 8, 14); r > 0; r -= 1)
      lines.push(Array.from({ length: 4 }, () => (chance(rng, 0.85) ? tok() : "")).join(","));
    const doc = new Y.Doc();
    seedYcsv(doc, lines.join("\n") + "\n", { origin: "seed" });
    const u = Y.encodeStateAsUpdate(doc);
    doc.destroy();
    return u;
  },
  edit(doc, rng, tok) {
    const { ref, parts } = firstSheet(doc);
    const rows = resolveOrder(parts.rowOrder.toArray(), parts.rowData);
    const cols = resolveOrder(parts.colOrder.toArray(), parts.colData);
    const action = weighted(rng, [
      [40, "write"],
      [5, "clear"],
      [12, "insert"],
      [8, "delete"],
      [8, "move"],
    ] as const);
    if (rows.length < 2 && (action === "delete" || action === "move")) return;
    switch (action) {
      case "write":
      case "clear":
        if (!rows.length) return;
        writeCells(ref, [
          {
            rowId: pick(rng, rows),
            colId: pick(rng, cols),
            value: action === "write" ? tok() : "",
          },
        ]);
        return;
      case "insert": {
        const n = int(rng, 1, 2);
        const ids = Array.from({ length: n }, () => `r_${tok()}`);
        doc.transact(() => {
          insertRows(ref, int(rng, 0, rows.length), n, ids);
          writeCells(
            ref,
            ids.flatMap((rowId) =>
              cols.filter(() => chance(rng, 0.7)).map((colId) => ({ rowId, colId, value: tok() })),
            ),
          );
        }, "local");
        return;
      }
      case "delete":
        deleteRows(ref, [int(rng, 0, rows.length - 1)]);
        return;
      case "move": {
        const from = int(rng, 0, rows.length - 1);
        moveRows(ref, from, 1, int(rng, 0, rows.length));
        return;
      }
    }
  },
  units(doc) {
    if (!sheetIds(doc).length) return [];
    const { parts } = firstSheet(doc);
    const cols = resolveOrder(parts.colOrder.toArray(), parts.colData);
    return resolveOrder(parts.rowOrder.toArray(), parts.rowData).map((id) => {
      const cells = parts.rowData.get(id) as Y.Map<string>;
      return { id, content: JSON.stringify(cols.map((c) => cells.get(c) ?? "")) };
    });
  },
  tokensOf: wordsIn,
  read: (doc) => docToText(doc),
  seed: (doc, text) => seedYcsv(doc, text, { origin: "seed" }),
  restore: (doc, text) =>
    doc.transact(() => void restoreWorkbookToText(doc, text), VERSION_RESTORE_ORIGIN),
};
