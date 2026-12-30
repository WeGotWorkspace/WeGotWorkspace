import type { Editor } from "@tiptap/react";
import {
  plainTextFromEditor,
  plainTextToTiptapContent,
} from "@/text-editor-core/src/text-editor-plain-content";
import { serializeMarkdownByBlock } from "@/text-editor-core/src/text-editor-markdown-blocks";

import type { TextEditorContentFormat } from "@/lib/files/text-content-format";

export {
  TEXT_EDITOR_CONTENT_FORMATS,
  type TextEditorContentFormat,
} from "@/lib/files/text-content-format";

type TextEditorMarkdownStorage = {
  markdown?: {
    getMarkdown: () => string;
  };
};

/**
 * Read editor document in the configured serialization format. Markdown is built one
 * top-level block at a time with a cache, so a long document costs about one block per
 * edit (#3306); the bytes are the same as the library's whole-document `getMarkdown()`.
 */
export function getTextEditorContent(editor: Editor, format: TextEditorContentFormat): string {
  if (format === "text") {
    return plainTextFromEditor(editor);
  }
  if (format === "markdown") {
    const markdown =
      serializeMarkdownByBlock(editor) ??
      (editor.storage as TextEditorMarkdownStorage).markdown?.getMarkdown();
    if (markdown != null) return markdown;
  }
  return editor.getHTML();
}

/** Replace the full document from HTML, Markdown, or plain text. */
export function setTextEditorContent(
  editor: Editor,
  content: string,
  format: TextEditorContentFormat = "html",
): void {
  if (format === "text") {
    editor.commands.setContent(plainTextToTiptapContent(content), { emitUpdate: false });
    return;
  }
  editor.commands.setContent(content, { emitUpdate: false });
}

/** Initial `useEditor` content for the configured format. */
export function initialTextEditorContent(content: string, format: TextEditorContentFormat) {
  if (format === "text") {
    return plainTextToTiptapContent(content);
  }
  return content;
}
