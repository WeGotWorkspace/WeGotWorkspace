import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import * as Y from "yjs";
import { WorkbookEngine } from "../src/sheets-core/engine/engine";
import { docToText, insertRows, sheetIds, SheetView, textToDoc, writeCells } from "../src/sheets-core/model";
import { benchText, COL_VARIANTS, type ColVariant } from "../src/scale/colformula-data";

/**
 * Spike 12, Node part (opt-in: COLF_BENCH=1, run with NODE_OPTIONS=--expose-gc).
 * - V8 heap of the doc and of the engine (the pane's Chromium has no measureUserAgentSpecificMemory);
 * - dependency-graph size;
 * - git diff of "insert a row in the middle" (+ type its inputs), as git shows it.
 * Writes results/spike-12/node.json.
 */
const gc = (globalThis as { gc?: () => void }).gc;
const heap = () => {
  gc?.();
  gc?.();
  return process.memoryUsage().heapUsed;
};
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1] as number;
const MB = 1048576;

function insertMiddle(doc: Y.Doc, variant: ColVariant): void {
  const id = sheetIds(doc)[0] as string;
  const view = new SheetView(doc, id);
  const sheet = { doc, id };
  const at = Math.floor(view.rowIds.length / 2);
  const [row] = insertRows(sheet, at, 1);
  const c = (ref: string) => view.colIdByRef(ref) as string;
  const writes = [
    { rowId: row as string, colId: c("product"), value: "Nieuw" },
    { rowId: row as string, colId: c("aantal"), value: "3" },
    { rowId: row as string, colId: c("prijs"), value: "1.25" },
  ];
  if (variant === "cell-bare") writes.push({ rowId: row as string, colId: c("totaal"), value: "=aantal*prijs" }, { rowId: row as string, colId: c("incl"), value: "=totaal*(1+btw)" });
  if (variant === "cell-num") writes.push({ rowId: row as string, colId: c("totaal"), value: `=aantal@${row}*prijs@${row}` }, { rowId: row as string, colId: c("incl"), value: `=totaal@${row}*(1+btw)` });
  writeCells(sheet, writes);
}

it.skipIf(!process.env.COLF_BENCH)("spike 12 node bench", { timeout: 1_800_000 }, () => {
  const sizes = (process.env.COLF_SIZES ?? "10000,50000,200000").split(",").map(Number);
  const runs = Number(process.env.COLF_RUNS ?? 3);
  const dir = mkdtempSync(join(tmpdir(), "colf-"));
  const out: unknown[] = [];
  for (const rows of sizes) {
    for (const variant of COL_VARIANTS) {
      const text = benchText(rows, variant);
      const docMB: number[] = [];
      const engineMB: number[] = [];
      const buildMs: number[] = [];
      const graph: Record<string, number> = {};
      for (let r = 0; r < runs; r += 1) {
        const h0 = heap();
        const doc = new Y.Doc();
        textToDoc(text, doc);
        const h1 = heap();
        const t = performance.now();
        const engine = new WorkbookEngine(doc);
        buildMs.push(performance.now() - t);
        const h2 = heap();
        docMB.push((h1 - h0) / MB);
        engineMB.push((h2 - h1) / MB);
        const e = engine as unknown as Record<string, Map<unknown, unknown>>;
        graph.precedents = e.precedents?.size ?? 0;
        graph.dependents = e.dependents?.size ?? 0;
        graph.cellAst = e.cellAst?.size ?? 0;
        graph.colParsed = e.colParsed?.size ?? 0;
        graph.raw = engine.raw.size;
        engine.destroy();
        doc.destroy();
      }
      // git diff of inserting a row in the middle
      const doc = new Y.Doc();
      textToDoc(text, doc);
      const before = docToText(doc);
      insertMiddle(doc, variant);
      const after = docToText(doc);
      const sub = join(dir, `${rows}-${variant}`);
      mkdirSync(sub);
      writeFileSync(join(sub, "a.ycsv"), before);
      writeFileSync(join(sub, "b.ycsv"), after);
      const diff = (args: string[]) => {
        try {
          return execFileSync("git", ["diff", "--no-index", ...args, "a.ycsv", "b.ycsv"], { cwd: sub, maxBuffer: 1 << 30 }).toString();
        } catch (error) {
          return String((error as { stdout?: Buffer }).stdout ?? "");
        }
      };
      const numstat = diff(["--numstat"]).trim().split(/\s+/);
      const patch = diff([]);
      const row = {
        rows,
        variant,
        fileBytes: Buffer.byteLength(text),
        docMB: median(docMB),
        engineMB: median(engineMB),
        nodeBuildMs: median(buildMs),
        graph,
        diffAdded: Number(numstat[0]),
        diffRemoved: Number(numstat[1]),
        diffBytes: Buffer.byteLength(patch),
      };
      console.log(JSON.stringify(row));
      out.push(row);
    }
  }
  mkdirSync("results/spike-12", { recursive: true });
  writeFileSync(`results/spike-12/${process.env.COLF_OUT ?? "node"}.json`, `${JSON.stringify({ node: process.version, gc: Boolean(gc), at: new Date().toISOString(), out }, null, 2)}\n`);
});
