import * as Y from "yjs";
import { benchText, type ColVariant } from "../src/scale/colformula-data";
import { docToText, insertRows, sheetIds, SheetView, textToDoc, writeCells } from "../src/sheets-core/model";
import { sheetsOf, partsOf } from "../src/sheets-core/model/workbook";

/**
 * Spike 12 bench: one config per page load (fresh heap), the real engine in a worker on a
 * replica doc fed with every update (as WorkerValues does). Plan: ?plan=rows:variant:mode,…
 * Results accumulate in localStorage "cf-results"; the page then loads the next config.
 */
const out = document.getElementById("out") as HTMLElement;
const log = (s: string) => {
  out.textContent += `\n${s}`;
};
const now = () => performance.now();
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
};

async function gzipSize(data: Uint8Array | string): Promise<number> {
  const blob = new Blob([data as BlobPart]);
  const buf = await new Response(blob.stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
  return buf.byteLength;
}

async function workerHeap(): Promise<number | null> {
  const p = performance as Performance & { measureUserAgentSpecificMemory?: () => Promise<{ breakdown: { bytes: number; attribution: { scope?: string }[] }[] }> };
  if (!crossOriginIsolated || !p.measureUserAgentSpecificMemory) return null;
  const r = await p.measureUserAgentSpecificMemory();
  let bytes = 0;
  for (const b of r.breakdown) if (b.attribution.some((a) => a.scope === "DedicatedWorkerGlobalScope")) bytes += b.bytes;
  return bytes;
}

type Msg = { kind: string; [k: string]: unknown };

async function run(rows: number, variant: ColVariant, mode: "time" | "mem") {
  const result: Record<string, unknown> = { rows, variant, mode, cells: (rows + 1) * 5, ua: navigator.userAgent, at: new Date().toISOString() };
  const text = benchText(rows, variant);
  result.fileBytes = new TextEncoder().encode(text).byteLength;
  result.fileGzip = await gzipSize(text);

  let t = now();
  const doc = new Y.Doc();
  textToDoc(text, doc);
  result.openMs = now() - t;
  const sheetId = sheetIds(doc)[0] as string;
  const sheet = { doc, id: sheetId };
  const view = new SheetView(doc, sheetId);
  const state = Y.encodeStateAsUpdate(doc);
  result.yjsBytes = state.byteLength;
  result.yjsGzip = await gzipSize(state);
  const v2 = Y.encodeStateAsUpdateV2(doc);
  result.yjsV2Bytes = v2.byteLength;
  result.yjsV2Gzip = await gzipSize(v2);

  const worker = new Worker(new URL("./engine-worker.ts", import.meta.url), { type: "module" });
  let next: ((m: Msg) => void) | null = null;
  const waiting = new Map<number, (m: Msg) => void>();
  worker.onmessage = (e: MessageEvent<Msg>) => {
    if (e.data.kind === "delta") waiting.get(e.data.id as number)?.(e.data);
    else next?.(e.data);
  };
  const ask = (msg: unknown, transfer: Transferable[] = []) =>
    new Promise<Msg>((resolve) => {
      next = resolve;
      worker.postMessage(msg, transfer);
    });

  if (mode === "mem") result.heapEmpty = await workerHeap();
  t = now();
  const loaded = await ask({ kind: "load", state: state.slice() });
  result.workerLoadMs = loaded.ms;
  if (mode === "mem") result.heapDoc = await workerHeap();
  const built = await ask({ kind: "build" });
  result.timeToValuesMs = now() - t;
  result.buildMs = built.buildMs;
  result.collectMs = built.collectMs;
  result.stats = built.stats;
  result.formulaCells = built.formulas;
  // what the main thread does with the ready message (values map)
  const values = new Map<string, unknown>();
  const keys = built.keys as string[];
  const vals = built.values as unknown[];
  for (let i = 0; i < keys.length; i += 1) values.set(keys[i] as string, vals[i]);
  if (mode === "mem") {
    result.heapEngine = await workerHeap();
    worker.terminate();
    return result;
  }

  let sent = 0;
  doc.on("update", (update: Uint8Array) => {
    worker.postMessage({ kind: "update", update, id: sent });
    sent += 1;
  });
  const roundtrip = async (fn: () => void) => {
    const id = sent;
    const done = new Promise<Msg>((resolve) => waiting.set(id, resolve));
    const t0 = now();
    fn();
    const writeMs = now() - t0;
    const delta = await done;
    return { writeMs, totalMs: now() - t0, workerMs: delta.workerMs as number, evaluated: delta.evaluated as number };
  };
  const colId = (ref: string) => view.colIdByRef(ref) as string;

  const edits = [];
  for (let i = 0; i < 9; i += 1) {
    const row = view.rowIds[Math.floor(((i + 1) * rows) / 10)] as string;
    edits.push(await roundtrip(() => writeCells(sheet, [{ rowId: row, colId: colId("prijs"), value: String(10 + i) }])));
  }
  result.edit = edits;

  const inserts = [];
  const types = [];
  for (let i = 0; i < 5; i += 1) {
    let added = "";
    inserts.push(
      await roundtrip(() => {
        [added] = insertRows(sheet, Math.floor(view.rowIds.length / 2), 1);
      }),
    );
    // Typing the new row's inputs: in the per-cell variants the editor (fill-down / Excel table
    // behaviour) also writes the row's formulas; in the column variant they are computed.
    types.push(
      await roundtrip(() => {
        const writes = [
          { rowId: added, colId: colId("product"), value: `Nieuw ${i}` },
          { rowId: added, colId: colId("aantal"), value: "3" },
          { rowId: added, colId: colId("prijs"), value: "1.25" },
        ];
        if (variant === "cell-bare") writes.push({ rowId: added, colId: colId("totaal"), value: "=aantal*prijs" }, { rowId: added, colId: colId("incl"), value: "=totaal*(1+btw)" });
        if (variant === "cell-num") writes.push({ rowId: added, colId: colId("totaal"), value: `=aantal@${added}*prijs@${added}` }, { rowId: added, colId: colId("incl"), value: `=totaal@${added}*(1+btw)` });
        writeCells(sheet, writes);
      }),
    );
  }
  result.insert = inserts;
  result.typeRow = types;

  // Change the formula of the whole column (fill down in the per-cell variants).
  const colEdits = [];
  for (let i = 0; i < 3; i += 1) {
    const factor = `${1 + (i + 1) / 10}`;
    colEdits.push(
      await roundtrip(() => {
        if (variant === "col") {
          partsOf(sheetsOf(doc).get(sheetId) as Y.Map<unknown>).colData.get(colId("totaal"))?.set("formula", `=aantal*prijs*${factor}`);
          return;
        }
        const ids = view.rowIds;
        const writes = [];
        for (let r = 0; r < ids.length - 1; r += 1) {
          const row = ids[r] as string;
          writes.push({ rowId: row, colId: colId("totaal"), value: variant === "cell-bare" ? `=aantal*prijs*${factor}` : `=aantal@${row}*prijs@${row}*${factor}` });
        }
        writeCells(sheet, writes);
      }),
    );
  }
  result.columnEdit = colEdits;

  const ser = [];
  let saved = "";
  for (let i = 0; i < 3; i += 1) {
    t = now();
    saved = docToText(doc);
    ser.push(now() - t);
  }
  result.serializeMs = ser;
  result.savedBytes = new TextEncoder().encode(saved).byteLength;
  result.yjsAfterBytes = Y.encodeStateAsUpdate(doc).byteLength;
  worker.terminate();
  return result;
}

async function main() {
  const params = new URLSearchParams(location.search);
  const plan = (params.get("plan") ?? "50000:col:time").split(",");
  const idx = Number(params.get("i") ?? 0);
  if (idx === 0 && params.get("keep") !== "1") localStorage.removeItem("cf-results");
  const step = plan[idx];
  if (!step) {
    const name = params.get("name");
    if (name) await fetch(`/__save?name=${encodeURIComponent(name)}`, { method: "POST", body: localStorage.getItem("cf-results") ?? "[]" });
    log("DONE");
    (window as unknown as { __done: boolean }).__done = true;
    return;
  }
  const [rows, variant, mode] = step.split(":");
  log(`run ${idx + 1}/${plan.length}: ${step} (isolated: ${crossOriginIsolated})`);
  await new Promise((r) => setTimeout(r, 300));
  const res = await run(Number(rows), variant as ColVariant, (mode as "time" | "mem") ?? "time");
  const all = JSON.parse(localStorage.getItem("cf-results") ?? "[]");
  all.push(res);
  localStorage.setItem("cf-results", JSON.stringify(all));
  log(JSON.stringify({ open: res.openMs, build: res.buildMs, ttv: res.timeToValuesMs }));
  params.set("i", String(idx + 1));
  params.set("keep", "1");
  location.search = params.toString();
}
main().catch((e) => log(`ERROR ${e instanceof Error ? e.stack : e}`));
