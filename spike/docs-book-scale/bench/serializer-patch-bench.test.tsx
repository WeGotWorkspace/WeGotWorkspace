/** @vitest-environment jsdom */
// Spike only (measurement, not a product test). Does fixing two quadratic spots in the Markdown
// serializer give the same bytes, faster? Patches are applied to the library objects at runtime here,
// nothing in node_modules changes. Run by bench/run-bench.sh serializer-patch-bench.test.tsx.
//  1. prosemirror-markdown atBlank(): /(^|\n)$/.test(this.out) scans the whole output so far on every
//     call. Patch: look at the last character only.
//  2. tiptap-markdown render(): after each inline mark it runs trimInline over the whole output string
//     (scanDelims builds a markdown-it state over all of it, substring copies). Patch: run the same
//     trim on the tail that starts one character before the mark, then glue the head back on.
import { writeFileSync } from "node:fs";
import { it } from "vitest";
import { Editor } from "@tiptap/core";
import { createTextEditorExtensions } from "@/text-editor-core/src/text-editor-extensions";
import { getTextEditorContent } from "@/text-editor-core/src/text-editor-content";
// @ts-expect-error plain .mjs outside the app
import { bookMarkdown } from "../../../spike/docs-book-scale/seed/book-md.mjs";

const SIZES = (process.env.SPIKE_BENCH_SIZES ?? "25,50,100,250,500,1000").split(",").map(Number);
const OUT = process.env.SPIKE_BENCH_OUT ?? "/tmp/serializer-patch-bench.json";

type State = { out: string; inlines: { start: number; end?: number; delimiter: string }[]; normalizeInline: (t: unknown) => { delimiter: string; start: number; end: number } };

function time<T>(fn: () => T): [number, T] {
  const t0 = performance.now();
  const r = fn();
  return [Math.round(performance.now() - t0), r];
}

it("serializer patch", { timeout: 3_600_000 }, () => {
  const rows: Record<string, unknown>[] = [];
  let patch: { on: () => void; off: () => void } | null = null;
  for (const pages of SIZES) {
    const { markdown } = bookMarkdown(pages) as { markdown: string };
    const editor = new Editor({ extensions: createTextEditorExtensions({ format: "markdown" }), content: markdown });
    if (!patch) patch = makePatch(editor);
    const [beforeMs, before] = time(() => getTextEditorContent(editor, "markdown"));
    patch.on();
    const [afterMs, after] = time(() => getTextEditorContent(editor, "markdown"));
    const mid = Math.floor(editor.state.doc.content.size / 2);
    editor.commands.insertContentAt(mid, "x");
    const [afterKeyMs, afterKey] = time(() => getTextEditorContent(editor, "markdown"));
    patch.off();
    const [beforeKeyMs, beforeKey] = time(() => getTextEditorContent(editor, "markdown"));
    const row = { pages, beforeMs, afterMs, sameBytes: before === after, beforeKeyMs, afterKeyMs, sameBytesAfterKey: beforeKey === afterKey, speedup: +(beforeMs / Math.max(1, afterMs)).toFixed(1) };
    console.log(JSON.stringify(row));
    rows.push(row);
    editor.destroy();
  }
  writeFileSync(OUT, JSON.stringify(rows, null, 2));
});

function makePatch(editor: Editor) {
  const storage = editor.storage as unknown as { markdown: { serializer: { serialize: (c: unknown) => string }; parser: { md: { inline: { State: new (...a: unknown[]) => { scanDelims: (p: number, b: boolean) => { can_open: boolean; can_close: boolean } } } } } } };
  // Find the two prototypes from a live serialisation: tiptap-markdown's state class and its
  // prosemirror-markdown base class.
  let sub: Record<string, unknown> | null = null;
  const md = storage.markdown.parser.md;
  // Read the class off a state created by the serializer's own code path: a tiny doc, with a
  // temporary wrapper on the paragraph rule that records the state's prototype.
  const tiny = new Editor({ extensions: createTextEditorExtensions({ format: "markdown" }), content: "a **b** c" });
  const tinyStorage = tiny.storage as unknown as typeof storage;
  const ser = tinyStorage.markdown.serializer as unknown as { serialize: (c: unknown) => string };
  // `nodes` is a getter that builds the rule table on every call; shadow it on this instance only.
  const nodesGetter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(ser), "nodes")!.get!;
  Object.defineProperty(ser, "nodes", {
    get() {
      const nodes = nodesGetter.call(this) as Record<string, (state: unknown, ...rest: unknown[]) => void>;
      const para = nodes.paragraph;
      nodes.paragraph = function (state: unknown, ...rest: unknown[]) {
        if (!sub) sub = Object.getPrototypeOf(state);
        return para.call(this, state, ...rest);
      };
      return nodes;
    },
  });
  ser.serialize(tiny.state.doc);
  tiny.destroy();
  if (!sub) throw new Error("state prototype not found");
  const subProto = sub as Record<string, unknown> & { render: (...a: unknown[]) => void };
  const baseProto = Object.getPrototypeOf(subProto) as Record<string, unknown> & { atBlank: () => boolean; render: (...a: unknown[]) => void };
  const origAtBlank = baseProto.atBlank;
  const origRender = subProto.render;

  // Same functions as tiptap-markdown, kept private there; copied to run them on a window.
  const scanDelims = (text: string, pos: number) => new md.inline.State(text, null, null, []).scanDelims(pos, true);
  const shiftDelim = (text: string, delim: string, start: number, offset: number) => {
    let res = text.substring(0, start) + text.substring(start + delim.length);
    res = res.substring(0, start + offset) + delim + res.substring(start + offset);
    return res;
  };
  const trimInline = (text: string, delim: string, from: number, to: number) => {
    let pos = from; let res = text;
    while (pos < to) { if (scanDelims(res, pos).can_open) break; res = shiftDelim(res, delim, pos, 1); pos++; }
    from = pos; pos = to;
    while (pos > from) { if (scanDelims(res, pos).can_close) break; res = shiftDelim(res, delim, pos, -1); pos--; }
    to = pos;
    if (to - from < delim.length + 1) res = res.substring(0, from) + res.substring(to + delim.length);
    return res;
  };
  function patchedRender(this: State, ...args: unknown[]) {
    (baseProto.render as (...a: unknown[]) => void).apply(this, args);
    const top = this.inlines[this.inlines.length - 1];
    if (top?.start && top?.end) {
      const { delimiter, start, end } = this.normalizeInline(top);
      // scanDelims reads one character before the position; keep that character in the window.
      const cut = Math.max(0, start - 1);
      this.out = this.out.slice(0, cut) + trimInline(this.out.slice(cut), delimiter, start - cut, end - cut);
      this.inlines.pop();
    }
  }
  function patchedAtBlank(this: State) {
    const o = this.out;
    return o.length === 0 || o.charCodeAt(o.length - 1) === 10;
  }
  return {
    on() { baseProto.atBlank = patchedAtBlank; subProto.render = patchedRender; },
    off() { baseProto.atBlank = origAtBlank; subProto.render = origRender; },
  };
}
