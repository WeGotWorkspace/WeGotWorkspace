/** @vitest-environment jsdom */
// Spike only (measurement, not a product test). Library costs of a book-sized document in jsdom,
// without the app around it. Copied into packages/apps/src by bench/run-bench.sh, run once, removed.
// jsdom is slower than Chrome; read the growth between sizes, not the absolute times.
import { writeFileSync } from "node:fs";
import { it } from "vitest";
import * as Y from "yjs";
import { Editor } from "@tiptap/core";
import { Fragment, type Node as PmNode } from "@tiptap/pm/model";
import { createTextEditorExtensions } from "@/text-editor-core/src/text-editor-extensions";
import { getTextEditorContent } from "@/text-editor-core/src/text-editor-content";
import { getAcceptedTextEditorContent } from "@/text-editor-core/src/text-editor-track-changes";
import {
  applyContentSeedToYDoc,
  readContentFromYDoc,
} from "@/text-editor-core/docs-collab/docs-collab-editor-surface";
import { markdownForSave } from "@/text-editor-core/docs-collab/docs-collab-save-body";
import { docSignature } from "@/lib/collab/docs-collab-utils";
// @ts-expect-error plain .mjs outside the app
import { bookMarkdown } from "../../../spike/docs-book-scale/seed/book-md.mjs";

const SIZES = (process.env.SPIKE_BENCH_SIZES ?? "25,50,100,250,500,1000").split(",").map(Number);
const OUT = process.env.SPIKE_BENCH_OUT ?? "/tmp/book-scale-bench.json";

function time<T>(fn: () => T): [number, T] {
  const t0 = performance.now();
  const r = fn();
  return [Math.round(performance.now() - t0), r];
}

it("book-scale library costs", { timeout: 3_600_000 }, () => {
  const rows: Record<string, unknown>[] = [];
  for (const pages of SIZES) {
    const { markdown } = bookMarkdown(pages) as { markdown: string };
    // Markdown -> editor document (what a first open or a Markdown fallback does).
    const [parseMs, editor] = time(() => new Editor({ extensions: createTextEditorExtensions({ format: "markdown" }), content: markdown }));
    // Editor document -> Markdown (each key today, several times).
    const [serializeMs, md] = time(() => getTextEditorContent(editor, "markdown"));
    const [acceptedMs] = time(() => getAcceptedTextEditorContent(editor, "markdown"));
    // Experiment (not product code): the same serializer, one top-level block at a time, with a
    // cache keyed by node identity. ProseMirror keeps unchanged blocks as the same objects across
    // edits, so after one keystroke only the edited block is serialized again.
    const serializer = (editor.storage as unknown as { markdown: { serializer: { serialize: (c: Fragment) => string } } }).markdown.serializer;
    const cache = new WeakMap<PmNode, string>();
    const blockwise = () => {
      const parts: string[] = [];
      editor.state.doc.forEach((block) => {
        let md = cache.get(block);
        if (md === undefined) { md = serializer.serialize(Fragment.from(block)).replace(/\n+$/, ""); cache.set(block, md); }
        parts.push(md);
      });
      return parts.join("\n\n");
    };
    const [blockwiseMs, bw] = time(blockwise);
    const mid = Math.floor(editor.state.doc.content.size / 2);
    editor.commands.insertContentAt(mid, "x");
    const [afterKeyWholeMs, whole2] = time(() => getTextEditorContent(editor, "markdown"));
    const [afterKeyBlockwiseMs, bw2] = time(blockwise);
    editor.destroy();
    // First open of an imported file: Markdown -> temp editor -> Y.Doc (applyContentSeedToYDoc).
    const ydoc = new Y.Doc();
    const [seedMs] = time(() => applyContentSeedToYDoc(ydoc, markdown, "markdown"));
    const [encodeMs, state] = time(() => Y.encodeStateAsUpdate(ydoc));
    const [loadMs] = time(() => { const d = new Y.Doc(); Y.applyUpdate(d, state); return d; });
    // What each save adds on top of the editor's Markdown: a second serialisation from a copy of the Y.Doc.
    const [readYMs, fromY] = time(() => readContentFromYDoc(ydoc, "markdown"));
    const [saveBodyMs] = time(() => markdownForSave(ydoc, md));
    const [signatureMs] = time(() => docSignature(md, ydoc));
    const row = {
      pages, markdownBytes: markdown.length, yjsBytes: state.byteLength,
      parseMs, serializeMs, acceptedMs, blockwiseMs, afterKeyWholeMs, afterKeyBlockwiseMs,
      blockwiseSameBytes: bw === md, blockwiseSameAfterKey: bw2 === whole2,
      blockwiseDiff: bw === md ? null : (() => { const i = [...md].findIndex((c, j) => c !== bw[j]); return JSON.stringify([md.slice(i - 60, i + 40), bw.slice(i - 60, i + 40)]); })(), seedMs, encodeMs, loadMs, readYMs, saveBodyMs, signatureMs,
      roundTripSame: fromY.length === md.length,
    };
    console.log(JSON.stringify(row));
    rows.push(row);
    ydoc.destroy();
  }
  writeFileSync(OUT, JSON.stringify(rows, null, 2));
});
