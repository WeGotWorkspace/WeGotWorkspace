/** @vitest-environment jsdom */
import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import StarterKit from "@tiptap/starter-kit";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { readDocxFixture } from "@/docs-core/src/docx-import/__tests__/fixtures/docx-fixtures";
import { convertDocxToMarkdown } from "@/docs-core/src/docx-import/docx-to-markdown";
import { DOCS_DEMO_MARKDOWN } from "@/lib/api/mock/docs-demo-content";
import type { TextEditorContentFormat } from "@/text-editor-core/src/text-editor-content";
import { EXPORT_FIXTURE_MARKDOWN } from "@/text-editor-core/src/export/text-editor-export-fixture";
import {
  MARKDOWN_CORPUS,
  PASTE_CORPUS,
} from "@/text-editor-core/src/markdown-golden/text-editor-markdown-corpus";
import {
  applyEdit,
  generateDocument,
  generateEdit,
  seededRandom,
} from "@/text-editor-core/src/markdown-golden/text-editor-markdown-generator";
import {
  createCollaborativeTextEditorExtensions,
  createTextEditorExtensions,
} from "@/text-editor-core/src/text-editor-extensions";
import { TEXT_EDITOR_DEMO_MARKDOWN } from "@/text-editor-core/src/text-editor-fixtures";
import { getTextEditorContent } from "@/text-editor-core/src/text-editor-content";
import { getAcceptedTextEditorContent } from "@/text-editor-core/src/text-editor-track-changes";
import {
  createTrackChangesSessionAuthor,
  DocsTrackChangesExtension,
} from "@/text-editor-core/src/text-editor-track-changes-marks";
import { applyContentSeedToYDoc, readContentFromYDoc } from "./docs-collab-editor-surface";

/**
 * Differential test (#3311): `readContentFromYDoc` turns the Y.Doc into ProseMirror content
 * without an editor view. Before, it bound a hidden editor to a copy of the doc and let the
 * binding render it. Both must give the same bytes for every shape a Docs or Notes body takes:
 * every Markdown fixture in the repo (also as plain text), seeded generated documents, the
 * state after each step of seeded edits made by a live collaborative editor (splits, joins,
 * lists, moves), pending suggestions, comment marks, an empty document and content that does
 * not fit the schema.
 */

const env = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
const SEED = env("COLLAB_READ_DIFF_SEED", 3311);
const DOCS = env("COLLAB_READ_DIFF_DOCS", 150);
const EDIT_RUNS = env("COLLAB_READ_DIFF_EDIT_RUNS", 20);
const EDIT_STEPS = env("COLLAB_READ_DIFF_EDIT_STEPS", 15);

/** The read as it was before #3311: a hidden editor bound to a copy of the doc. */
function hiddenEditorRead(source: Y.Doc, format: TextEditorContentFormat): string {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(source));
  const editor = new Editor({
    extensions: [
      StarterKit.configure({ undoRedo: false, link: false, underline: false, hardBreak: false }),
      Collaboration.configure({ document: copy }),
      ...createTextEditorExtensions({ format }).filter((ext) => ext.name !== "starterKit"),
      DocsTrackChangesExtension,
    ],
    editorProps: { attributes: { class: "text-editor-prose focus:outline-none" } },
  });
  try {
    return getAcceptedTextEditorContent(editor, format);
  } finally {
    editor.destroy();
    copy.destroy();
  }
}

/** Pending suggestions left out as before #3311: rejected in a temporary editor with a view. */
function acceptedWithView(editor: Editor, format: TextEditorContentFormat): string {
  const temp = new Editor({
    extensions: [
      ...createTextEditorExtensions({
        format,
        fetchImageContent: async () => {
          throw new Error("export does not fetch image bytes");
        },
      }),
      DocsTrackChangesExtension.configure({ author: createTrackChangesSessionAuthor() }),
    ],
    content: editor.getJSON(),
  });
  temp.commands.rejectAll();
  const accepted = getTextEditorContent(temp, format);
  temp.destroy();
  return accepted;
}

const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  vi.restoreAllMocks();
});

const report = { comparisons: 0, documents: 0, editSteps: 0 };
afterAll(() => {
  console.info(`collab read differential: ${JSON.stringify(report)}`);
});

/** A live collaborative editor bound to `doc`, as Docs and Notes run it. */
function liveEditor(doc: Y.Doc): Editor {
  const editor = new Editor({
    extensions: createCollaborativeTextEditorExtensions({
      format: "markdown",
      document: doc,
      awareness: new Awareness(doc),
      user: { name: "Ada", color: "#2563eb" },
      trackChangesUserKey: "ada:docs/read-diff.md",
    }),
  });
  editors.push(editor);
  return editor;
}

function dropEditor(editor: Editor) {
  editor.destroy();
  editors.splice(editors.indexOf(editor), 1);
}

function expectSameRead(doc: Y.Doc, label: string, format: TextEditorContentFormat = "markdown") {
  const mount = vi.spyOn(Editor.prototype, "mount");
  const read = readContentFromYDoc(doc, format);
  expect(mount, `${label}: the read mounts no editor view`).not.toHaveBeenCalled();
  mount.mockRestore();
  report.comparisons += 1;
  expect(read, label).toBe(hiddenEditorRead(doc, format));
}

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

describe("readContentFromYDoc without an editor view", () => {
  it("every Markdown fixture in the repo, seeded into a collab doc", async () => {
    for (const { name, markdown } of await repoFixtures()) {
      const doc = new Y.Doc();
      applyContentSeedToYDoc(doc, markdown, "markdown");
      report.documents += 1;
      expectSameRead(doc, name);
      doc.destroy();
    }
  });

  it("every Markdown fixture seeded and read as plain text", async () => {
    for (const { name, markdown } of await repoFixtures()) {
      const doc = new Y.Doc();
      applyContentSeedToYDoc(doc, markdown, "text");
      report.documents += 1;
      expectSameRead(doc, `${name} (text)`, "text");
      doc.destroy();
    }
  });

  it(`${DOCS} seeded generated documents written by a live editor`, { timeout: 600_000 }, () => {
    for (let i = 0; i < DOCS; i += 1) {
      const doc = new Y.Doc();
      const editor = liveEditor(doc);
      editor.commands.setContent(generateDocument(seededRandom(SEED * 100_003 + i)));
      report.documents += 1;
      expectSameRead(doc, `generated document ${i}`);
      dropEditor(editor);
      doc.destroy();
    }
  });

  it("after every step of seeded edits in a live editor", { timeout: 600_000 }, () => {
    for (let run = 0; run < EDIT_RUNS; run += 1) {
      const r = seededRandom(SEED * 7_919 + run);
      const doc = new Y.Doc();
      const editor = liveEditor(doc);
      editor.commands.setContent(generateDocument(r, 8));
      for (let step = 0; step < EDIT_STEPS; step += 1) {
        const edit = generateEdit(r, editor.state.doc.content.size, editor.state.doc.childCount);
        try {
          applyEdit(editor, edit);
        } catch {
          continue;
        }
        report.editSteps += 1;
        expectSameRead(doc, `run ${run}, step ${step}: ${JSON.stringify(edit)}`);
      }
      dropEditor(editor);
      doc.destroy();
    }
  });

  it("pending suggestions and comment marks", () => {
    const doc = new Y.Doc();
    const editor = liveEditor(doc);
    editor.commands.setContent(
      "<h2>Plan</h2><p>Hello old new world</p><ul><li><p>One</p><ul><li><p>Nested</p></li></ul></li></ul><p>Second line</p>",
    );
    const start = editor.state.doc.child(0).nodeSize + 1;
    const text = editor.state.doc.child(1).textContent;
    const at = (word: string) => start + text.indexOf(word);
    const change = {
      changeId: "ch_1",
      authorId: "tc_1",
      authorName: "Ada",
      authorColor: "#2563eb",
    };
    editor
      .chain()
      .setTextSelection({ from: at("old"), to: at("old") + 3 })
      .setMark("deletion", change)
      .setTextSelection({ from: at("new"), to: at("new") + 3 })
      .setMark("insertion", change)
      .run();
    expectSameRead(doc, "suggestions");
    expect(getAcceptedTextEditorContent(editor, "markdown")).toBe(
      acceptedWithView(editor, "markdown"),
    );
    editor
      .chain()
      .setTextSelection({ from: at("Hello"), to: at("Hello") + 5 })
      .setComment({ id: "c_1" })
      .run();
    expectSameRead(doc, "suggestions and a comment");
    expectSameRead(doc, "suggestions and a comment (text)", "text");
    // The temporary editor that rejects them has no view now: same bytes as with one.
    expect(getAcceptedTextEditorContent(editor, "markdown")).toBe(
      acceptedWithView(editor, "markdown"),
    );
    expect(getAcceptedTextEditorContent(editor, "markdown")).not.toContain("new");
  });

  it("an empty document and content that does not fit the schema", () => {
    expectSameRead(new Y.Doc(), "empty doc");

    const doc = new Y.Doc();
    const editor = liveEditor(doc);
    editor.commands.setContent("<p>Before</p><p>After</p>");
    dropEditor(editor);
    const fragment = doc.getXmlFragment("default");
    doc.transact(() => {
      const unknown = new Y.XmlElement("notANode");
      unknown.insert(0, [new Y.XmlText("lost")]);
      fragment.insert(1, [unknown]);
      const nested = new Y.XmlElement("paragraph");
      nested.insert(0, [new Y.XmlElement("paragraph")]);
      fragment.insert(2, [nested]);
    });
    expectSameRead(doc, "unknown and misplaced nodes");
  });
});
