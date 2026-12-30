/** @vitest-environment jsdom */
import { Editor, type Extensions, type JSONContent } from "@tiptap/core";
import { afterAll, describe, expect, it } from "vitest";
import { readDocxFixture } from "@/docs-core/src/docx-import/__tests__/fixtures/docx-fixtures";
import { convertDocxToMarkdown } from "@/docs-core/src/docx-import/docx-to-markdown";
import { DOCS_DEMO_MARKDOWN } from "@/lib/api/mock/docs-demo-content";
import { EXPORT_FIXTURE_MARKDOWN } from "./export/text-editor-export-fixture";
import { MARKDOWN_CORPUS, PASTE_CORPUS } from "./markdown-golden/text-editor-markdown-corpus";
import {
  applyEdit,
  type EditStep,
  generateDocument,
  generateEdit,
  seededRandom,
} from "./markdown-golden/text-editor-markdown-generator";
import { setTextEditorContent } from "./text-editor-content";
import { createTextEditorExtensions } from "./text-editor-extensions";
import { TEXT_EDITOR_DEMO_MARKDOWN } from "./text-editor-fixtures";
import { serializeMarkdownByBlock, takeMarkdownBlockStats } from "./text-editor-markdown-blocks";
import { DocsTrackChangesExtension } from "./text-editor-track-changes-marks";

/**
 * Differential test (#3306): the library's whole-document serialiser (what Docs and Notes
 * saved with before) against the per-block cached one, on every Markdown fixture in the
 * repo, on seeded generated documents, and after every step of seeded random edits (the
 * cache). Any difference fails with the smallest document (and edit steps) that still
 * shows it, and both outputs.
 *
 * CI runs a fixed seed at a size that fits a jsdom shard. Bigger runs are local. jsdom keeps
 * memory for every serialisation of an HTML mark (`<u>`, `<mark>`; both serialisers alike),
 * so split a big run into processes by seed, about 2,000 documents each:
 *   for seed in 1 2 3 4 5 6 7 8 9 10; do MARKDOWN_DIFF_SEED=$seed MARKDOWN_DIFF_DOCS=2000 \
 *     MARKDOWN_DIFF_EDIT_RUNS=200 pnpm --dir packages/apps exec vitest run --project unit \
 *     --reporter=verbose src/text-editor-core/src/text-editor-markdown-differential.test.ts; done
 * The last test annotates the run: documents, edit steps, comparisons, and how often the
 * per-block path fell back to one whole-document conversion.
 */

const env = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
const SEED = env("MARKDOWN_DIFF_SEED", 3306);
const DOCS = env("MARKDOWN_DIFF_DOCS", 800);
const EDIT_RUNS = env("MARKDOWN_DIFF_EDIT_RUNS", 60);
const EDIT_STEPS = env("MARKDOWN_DIFF_EDIT_STEPS", 25);

/** The editor sets that save Markdown from these nodes: Docs and Notes bodies, comments. */
const SETS: Record<string, () => Extensions> = {
  docs: () => [...createTextEditorExtensions({ format: "markdown" }), DocsTrackChangesExtension],
  "full-linkify": () =>
    createTextEditorExtensions({ format: "markdown", links: { linkify: true, openOnClick: true } }),
};

const report = {
  seed: SEED,
  documents: 0,
  invalidDocuments: 0,
  editRuns: 0,
  editSteps: 0,
  comparisons: 0,
  fallbacks: 0,
  fixtures: 0,
};

const editors = new Map<string, Editor>();
function editorFor(key: string, set = key): Editor {
  let editor = editors.get(key);
  if (!editor) {
    editor = new Editor({ extensions: SETS[set](), content: "" });
    editors.set(key, editor);
  }
  return editor;
}

afterAll(() => {
  for (const editor of editors.values()) editor.destroy();
});

type Outputs = { blocks: string | null; whole: string; fallback: boolean };

function outputs(editor: Editor): Outputs {
  takeMarkdownBlockStats();
  const blocks = serializeMarkdownByBlock(editor);
  const fallback = takeMarkdownBlockStats().wholeDocument > 0;
  const whole = (
    editor.storage as unknown as { markdown: { getMarkdown: () => string } }
  ).markdown.getMarkdown();
  return { blocks, whole, fallback };
}

/** Compares and counts; true when the two serialisers differ. */
function differs(editor: Editor): boolean {
  const { blocks, whole, fallback } = outputs(editor);
  report.comparisons += 1;
  if (fallback) report.fallbacks += 1;
  return blocks !== whole;
}

function load(editor: Editor, doc: JSONContent): boolean {
  try {
    editor.schema.nodeFromJSON(doc).check();
  } catch {
    return false;
  }
  editor.commands.setContent(doc, { emitUpdate: false });
  return true;
}

// ---- shrinking ---------------------------------------------------------------------------

const clone = <T>(value: T): T => structuredClone(value);

/** Smaller variants of a document: one element removed, a node unwrapped, marks or text cut. */
function* smaller(doc: JSONContent): Generator<JSONContent> {
  const paths: number[][] = [];
  const walk = (node: JSONContent, path: number[]) => {
    paths.push(path);
    node.content?.forEach((child, i) => walk(child, [...path, i]));
  };
  walk(doc, []);
  const at = (root: JSONContent, path: number[]) =>
    path.reduce<JSONContent>((node, i) => node.content![i], root);
  for (const path of paths.slice(1)) {
    const parentPath = path.slice(0, -1);
    const index = path[path.length - 1];
    const removed = clone(doc);
    at(removed, parentPath).content!.splice(index, 1);
    yield removed;
    const node = at(doc, path);
    if (node.content?.length) {
      const unwrapped = clone(doc);
      at(unwrapped, parentPath).content!.splice(index, 1, ...clone(node.content));
      yield unwrapped;
    }
    if (node.marks?.length) {
      for (let m = 0; m < node.marks.length; m++) {
        const fewer = clone(doc);
        at(fewer, path).marks!.splice(m, 1);
        yield fewer;
      }
    }
    if (node.text && node.text.length > 1) {
      for (const text of [
        node.text.slice(0, node.text.length >> 1),
        node.text.slice(1),
        node.text.slice(0, -1),
      ]) {
        const shorter = clone(doc);
        at(shorter, path).text = text;
        yield shorter;
      }
    }
    if (node.attrs && Object.keys(node.attrs).length) {
      const plain = clone(doc);
      delete at(plain, path).attrs;
      yield plain;
    }
  }
}

/** Tries at most this many candidates in one shrink, so a large failure still reports. */
const SHRINK_BUDGET = 4000;

function shrinkDocument(doc: JSONContent, fails: (doc: JSONContent) => boolean): JSONContent {
  let current = doc;
  let tries = 0;
  for (let progress = true; progress && tries < SHRINK_BUDGET;) {
    progress = false;
    for (const candidate of smaller(current)) {
      if (++tries > SHRINK_BUDGET) break;
      if (fails(candidate)) {
        current = candidate;
        progress = true;
        break;
      }
    }
  }
  return current;
}

function firstDifference({ blocks, whole }: Outputs): string {
  const a = blocks ?? "";
  let i = 0;
  while (i < a.length && a[i] === whole[i]) i++;
  const near = (text: string) => JSON.stringify(text.slice(Math.max(0, i - 30), i + 30));
  return `${i}: whole ${near(whole)} / per block ${near(a)}`;
}

function failure(title: string, set: string, doc: JSONContent, out: Outputs, steps?: EditStep[]) {
  return [
    `${title} (seed ${SEED}, editor set ${set})`,
    `smallest document: ${JSON.stringify(doc)}`,
    ...(steps ? [`edit steps: ${JSON.stringify(steps)}`] : []),
    `first difference at ${firstDifference(out)}`,
    `whole document: ${JSON.stringify(out.whole)}`,
    `per block:      ${JSON.stringify(out.blocks)}`,
  ].join("\n");
}

// ---- fixtures ----------------------------------------------------------------------------

const DOCX_FIXTURES = [
  "headings.docx",
  "lists.docx",
  "table.docx",
  "image-link.docx",
  "report.docx",
  "google-export.docx",
] as const;

async function repoFixtures(): Promise<{ name: string; markdown: string }[]> {
  const imports = await Promise.all(
    DOCX_FIXTURES.map(async (name) => ({
      name: `import ${name}`,
      markdown: (await convertDocxToMarkdown(readDocxFixture(name))).markdown,
    })),
  );
  return [
    ...MARKDOWN_CORPUS,
    ...PASTE_CORPUS,
    { name: "text editor demo", markdown: TEXT_EDITOR_DEMO_MARKDOWN },
    { name: "export fixture", markdown: EXPORT_FIXTURE_MARKDOWN },
    { name: "docs demo", markdown: DOCS_DEMO_MARKDOWN },
    ...imports,
  ];
}

describe("Markdown differential: whole document vs per block", () => {
  it("every Markdown fixture in the repo, in each editor set", async () => {
    const fixtures = await repoFixtures();
    for (const set of Object.keys(SETS)) {
      const editor = editorFor(set);
      for (const { name, markdown } of fixtures) {
        setTextEditorContent(editor, markdown, "markdown");
        report.fixtures += 1;
        const out = outputs(editor);
        expect(out.blocks, `${set}: ${name}`).toBe(out.whole);
      }
    }
  });

  it(`${DOCS} seeded generated documents`, { timeout: 600_000 }, () => {
    const sets = Object.keys(SETS);
    for (let i = 0; i < DOCS; i++) {
      const set = sets[i % sets.length];
      const editor = editorFor(set);
      const doc = generateDocument(seededRandom(SEED * 100_003 + i));
      if (!load(editor, doc)) {
        report.invalidDocuments += 1;
        continue;
      }
      report.documents += 1;
      if (!differs(editor)) continue;
      const fails = (candidate: JSONContent) => load(editor, candidate) && differs(editor);
      const smallest = shrinkDocument(editor.getJSON(), fails);
      load(editor, smallest);
      expect.fail(failure(`generated document ${i} differs`, set, smallest, outputs(editor)));
    }
  });

  it(
    `${EDIT_RUNS} seeded edit sequences of ${EDIT_STEPS} steps, compared after every step`,
    { timeout: 600_000 },
    () => {
      const sets = Object.keys(SETS);
      for (let run = 0; run < EDIT_RUNS; run++) {
        const set = sets[run % sets.length];
        const r = seededRandom(SEED * 7_919 + run + 1);
        const start = generateDocument(r, 8);
        const editor = editorFor(set);
        if (!load(editor, start)) continue;
        report.editRuns += 1;
        const steps: EditStep[] = [];
        for (let s = 0; s < EDIT_STEPS; s++) {
          const step = generateEdit(r, editor.state.doc.content.size, editor.state.doc.childCount);
          applyEdit(editor, step);
          steps.push(step);
          report.editSteps += 1;
          if (!differs(editor)) continue;
          const { doc, kept } = shrinkEdits(set, start, steps);
          const replayed = replay(set, doc, kept);
          expect.fail(failure(`edit run ${run}, step ${s} differs`, set, doc, replayed.out, kept));
        }
      }
    },
  );

  it("reports the run", async ({ annotate }) => {
    await annotate(JSON.stringify(report));
    expect(report.documents + report.editRuns).toBeGreaterThan(0);
  });
});

/**
 * The document, then each step with a comparison after it, as the cache sees it. Runs in
 * a second editor of the set: loading a document gives new nodes, so no cache entry of an
 * earlier replay is reused.
 */
function replay(
  set: string,
  doc: JSONContent,
  steps: EditStep[],
): { failed: boolean; out: Outputs } {
  const editor = editorFor(`${set} replay`, set);
  if (!load(editor, doc)) return { failed: false, out: outputs(editor) };
  let out = outputs(editor);
  if (out.blocks !== out.whole) return { failed: true, out };
  for (const step of steps) {
    applyEdit(editor, step);
    out = outputs(editor);
    if (out.blocks !== out.whole) return { failed: true, out };
  }
  return { failed: false, out };
}

/** Drops edit steps, then shrinks the start document, while the replay still differs. */
function shrinkEdits(set: string, doc: JSONContent, steps: EditStep[]) {
  let kept = steps;
  for (let i = kept.length - 1; i >= 0; i--) {
    const without = [...kept.slice(0, i), ...kept.slice(i + 1)];
    if (replay(set, doc, without).failed) kept = without;
  }
  const smallest = shrinkDocument(doc, (candidate) => replay(set, candidate, kept).failed);
  return { doc: smallest, kept };
}
