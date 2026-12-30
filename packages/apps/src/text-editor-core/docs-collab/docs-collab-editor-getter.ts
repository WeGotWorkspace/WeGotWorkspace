import type { Editor } from "@tiptap/core";
import type { TextEditorContentFormat } from "@/text-editor-core/src/text-editor-content";
import { getAcceptedTextEditorContent } from "@/text-editor-core/src/text-editor-track-changes";

/** The editor each content getter reads, so the save path can tell it is the bound one. */
const editorOfGetter = new WeakMap<() => string, Editor>();

/**
 * The save body getter for a collab editor: its text with pending suggestions left out.
 * The save path looks up the editor behind it (#3311) to skip reading the Y.Doc a second
 * time while that editor shows what the Y.Doc holds.
 */
export function collabEditorContentGetter(
  editor: Editor,
  format: TextEditorContentFormat,
): () => string {
  const getter = () => getAcceptedTextEditorContent(editor, format);
  editorOfGetter.set(getter, editor);
  return getter;
}

/** The editor a getter from {@link collabEditorContentGetter} reads; null for any other. */
export function editorBehindGetter(getter: (() => string) | null): Editor | null {
  return getter ? (editorOfGetter.get(getter) ?? null) : null;
}
