/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  applyContentSeedToYDoc,
  readContentFromYDoc,
} from "@/text-editor-core/docs-collab/docs-collab-editor-surface";
import { EXTERNAL_REBUILD_ORIGIN } from "@/text-editor-core/docs-collab/docs-collab-external-write";
import { docToText } from "@/sheets-core/src/model/file";
import { moveRows, writeCells } from "@/sheets-core/src/model/ops";
import { resolveOrder } from "@/sheets-core/src/model/order";
import { seedYcsv } from "@/sheets-core/src/collab/shape";
import { partsOf, sheetIds, sheetsOf } from "@/sheets-core/src/model/workbook";
import {
  RESTORE_ORIGIN,
  restoreByIdentity,
  restoreByRebuild,
  restoreByReconcile,
} from "./restore-docs";
import {
  restoreSheetByIdentity,
  restoreSheetByRebuild,
  restoreSheetBySource,
} from "./restore-sheets";

/** Spike #2399 slice 2: undo after a restore, and restore time on large documents. */

const md = (blocks: string[]) => blocks.join("\n\n");

describe("undo after restore (per-user Y.UndoManager tracking the restore origin)", () => {
  const v = md(["Alpha one two", "Beta three four", "Gamma five six"]);
  const c = md(["Alpha one two changed", "Inserted block", "Gamma five six"]);

  for (const name of ["identity", "reconcile", "rebuild"] as const) {
    it(`${name}: one undo step brings the current version back, and keeps a peer's later edit`, () => {
      const doc = new Y.Doc();
      applyContentSeedToYDoc(doc, c, "markdown");
      const peer = new Y.Doc();
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
      const frag = doc.getXmlFragment("default");
      const undo = new Y.UndoManager(frag, {
        trackedOrigins: new Set([RESTORE_ORIGIN, EXTERNAL_REBUILD_ORIGIN]),
        captureTimeout: 0,
      });
      const before = readContentFromYDoc(doc, "markdown");
      if (name === "identity") restoreByIdentity(doc, v, "markdown", { pairThreshold: 0 });
      else if (name === "reconcile") restoreByReconcile(doc, v, "markdown");
      else restoreByRebuild(doc, v, "markdown", Y.encodeStateAsUpdate(doc));
      expect(readContentFromYDoc(doc, "markdown")).toBe(v);
      // A peer that never saw the restore types into the last block.
      const last = peer.getXmlFragment("default").get(2) as Y.XmlElement;
      (last.get(0) as Y.XmlText).insert(0, "Peer ");
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));
      const stack = undo.undoStack.length;
      undo.undo();
      const after = readContentFromYDoc(doc, "markdown");
      console.log(
        `UNDO ${name} steps=${stack} before=${JSON.stringify(before)} afterUndo=${JSON.stringify(after)}`,
      );
      // Report-only: the expectation per strategy is in the report.
    });
  }
});

describe.skipIf(!process.env.RESTORE_BENCH)(
  "restore time on large documents (RESTORE_BENCH=1)",
  () => {
    it("Docs: 1,000 blocks, old version differs in 100 blocks", () => {
      const blocks = Array.from(
        { length: 1000 },
        (_, i) => `Block ${i} with some words in it number ${i}`,
      );
      const old = blocks
        .map((b, i) => (i % 10 === 3 ? `${b} edited` : b))
        .filter((_, i) => i % 97 !== 5);
      for (const name of ["identity", "reconcile", "rebuild"] as const) {
        const doc = new Y.Doc();
        applyContentSeedToYDoc(doc, md(blocks), "markdown");
        const sv = Y.encodeStateVector(doc);
        const ds = Y.createDeleteSetFromStructStore(doc.store);
        const t0 = performance.now();
        if (name === "identity") restoreByIdentity(doc, md(old), "markdown", { pairThreshold: 0 });
        else if (name === "reconcile") restoreByReconcile(doc, md(old), "markdown");
        else restoreByRebuild(doc, md(old), "markdown", Y.encodeStateAsUpdate(doc));
        const ms = performance.now() - t0;
        const sent = Y.encodeStateAsUpdate(doc, sv).byteLength;
        void ds;
        console.log(
          "docs-1000",
          name,
          `${ms.toFixed(0)} ms`,
          `update ${(sent / 1024).toFixed(1)} KiB`,
          `state ${(Y.encodeStateAsUpdate(doc).byteLength / 1024).toFixed(0)} KiB`,
        );
        expect(readContentFromYDoc(doc, "markdown")).toBe(md(old));
      }
    }, 300_000);

    it("Sheets: 10,000 rows, old version differs in 200 cells and 50 moved rows", () => {
      const rows = Array.from({ length: 10_000 }, (_, r) => `r${r}a,r${r}b,r${r}c,${r}`);
      const text = ["---", "ycsv_version: 1", "---", "a,b,c,d", ...rows].join("\n") + "\n";
      for (const name of ["identity", "source", "rebuild"] as const) {
        const doc = new Y.Doc();
        seedYcsv(doc, text, { origin: "seed" });
        const old = docToText(doc);
        const sheet = { doc, id: sheetIds(doc)[0] as string };
        const p = partsOf(sheetsOf(doc).get(sheet.id) as Y.Map<unknown>);
        const ids = resolveOrder(p.rowOrder.toArray(), p.rowData);
        const cols = resolveOrder(p.colOrder.toArray(), p.colData);
        writeCells(
          sheet,
          Array.from({ length: 200 }, (_, i) => ({
            rowId: ids[i * 47] as string,
            colId: cols[i % 4] as string,
            value: `x${i}`,
          })),
        );
        for (let i = 0; i < 50; i += 1) moveRows(sheet, i * 190, 1, 9_000 - i * 3);
        const sv = Y.encodeStateVector(doc);
        const t0 = performance.now();
        if (name === "identity") restoreSheetByIdentity(doc, old, { pairByPosition: false });
        else if (name === "source") restoreSheetBySource(doc, old);
        else restoreSheetByRebuild(doc, old, Y.encodeStateAsUpdate(doc));
        const ms = performance.now() - t0;
        const sent = Y.encodeStateAsUpdate(doc, sv).byteLength;
        console.log(
          "sheets-10k",
          name,
          `${ms.toFixed(0)} ms`,
          `update ${(sent / 1024).toFixed(1)} KiB`,
          `state ${(Y.encodeStateAsUpdate(doc).byteLength / 1024).toFixed(0)} KiB`,
        );
        expect(docToText(doc)).toBe(old);
      }
    }, 300_000);
  },
);
