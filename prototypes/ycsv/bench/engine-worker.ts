import * as Y from "yjs";
import { WorkbookEngine } from "../src/sheets-core/engine/engine";

/** The real worker (src/sheets-core/engine/worker.ts), split into load and build so each can be timed and measured. */
const doc = new Y.Doc();
let engine: WorkbookEngine | null = null;

self.onmessage = (event: MessageEvent) => {
  const m = event.data;
  if (m.kind === "load") {
    const t = performance.now();
    Y.applyUpdate(doc, m.state, "remote");
    self.postMessage({ kind: "loaded", ms: performance.now() - t });
  } else if (m.kind === "build") {
    const t = performance.now();
    engine = new WorkbookEngine(doc);
    engine.trackDirty = true;
    const buildMs = performance.now() - t;
    const t2 = performance.now();
    const keys: string[] = [];
    const values: unknown[] = [];
    for (const key of engine.formulaKeys()) {
      keys.push(key);
      values.push(engine.getValue(key) ?? "");
    }
    const collectMs = performance.now() - t2;
    self.postMessage({ kind: "built", buildMs, collectMs, stats: { ...engine.stats }, formulas: keys.length, keys, values });
  } else if (m.kind === "update" && engine) {
    const t = performance.now();
    engine.lastDirtyKeys = [];
    Y.applyUpdate(doc, m.update, "remote");
    const keys = engine.lastDirtyKeys;
    const values = keys.map((key) => engine?.getValue(key) ?? "");
    self.postMessage({ kind: "delta", id: m.id, workerMs: performance.now() - t, evaluated: keys.length, keys, values });
  }
};
