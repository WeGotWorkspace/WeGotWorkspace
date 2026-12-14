import { Editor, type Extensions, type JSONContent } from "@tiptap/core";
import { getTextEditorContent, setTextEditorContent } from "../text-editor-content";
import type { MarkdownCorpusCase } from "./text-editor-markdown-corpus";

/** What one corpus case becomes: the saved Markdown, the document it loaded as, and a resave if it moved. */
export type MarkdownGoldenEntry = {
  saved: string;
  /** Present only when loading `saved` and saving again does not give `saved` back. */
  resaved?: string;
  doc: JSONContent;
  /** Plain-text clipboard of the whole document (copy-out). */
  copied?: string;
};

const editors: Editor[] = [];

export function destroyGoldenEditors(): void {
  for (const editor of editors.splice(0)) editor.destroy();
}

function make(extensions: Extensions): Editor {
  const editor = new Editor({ extensions, content: "" });
  editors.push(editor);
  return editor;
}

function copiedText(editor: Editor): string {
  editor.commands.selectAll();
  return editor.view.serializeForClipboard(editor.state.selection.content()).text;
}

/** Load each case as stored Markdown and save it back, as a Doc, Note or comment does. */
export function loadAndSaveCorpus(
  extensions: () => Extensions,
  corpus: readonly MarkdownCorpusCase[],
  options: { copy?: boolean } = {},
): Record<string, MarkdownGoldenEntry> {
  const out: Record<string, MarkdownGoldenEntry> = {};
  for (const { name, markdown } of corpus) {
    const editor = make(extensions());
    setTextEditorContent(editor, markdown, "markdown");
    const saved = getTextEditorContent(editor, "markdown");
    const doc = editor.getJSON();
    const copied = options.copy ? copiedText(editor) : undefined;
    const again = make(extensions());
    setTextEditorContent(again, saved, "markdown");
    const resaved = getTextEditorContent(again, "markdown");
    out[name] = {
      saved,
      ...(resaved === saved ? {} : { resaved }),
      doc,
      ...(copied === undefined ? {} : { copied }),
    };
  }
  return out;
}

/** jsdom has no ClipboardEvent: a paste event whose clipboard holds only plain text. */
function plainTextPasteEvent(text: string): ClipboardEvent {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  const clipboardData = {
    types: ["text/plain"],
    files: [],
    items: [],
    getData: (type: string) => (type === "text/plain" ? text : ""),
  };
  Object.defineProperty(event, "clipboardData", { value: clipboardData });
  return event as ClipboardEvent;
}

/**
 * Paste each case into an empty editor as a browser does (Cmd+V, a clipboard holding only
 * plain text); what the editor then saves. `view.pasteText` would take the Shift+paste
 * path, which never reads Markdown.
 */
export function pasteCorpus(
  extensions: () => Extensions,
  corpus: readonly MarkdownCorpusCase[],
): Record<string, MarkdownGoldenEntry> {
  const out: Record<string, MarkdownGoldenEntry> = {};
  for (const { name, markdown } of corpus) {
    const editor = make(extensions());
    editor.commands.focus();
    editor.view.dom.dispatchEvent(plainTextPasteEvent(markdown));
    out[name] = { saved: getTextEditorContent(editor, "markdown"), doc: editor.getJSON() };
  }
  return out;
}

export function goldenJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}
