import { Extension, type Editor } from "@tiptap/core";

/**
 * Keeps the node views the editor view was created with.
 *
 * `EditorContent` calls `editor.createNodeViews()` when it mounts. That hands the view new
 * node view functions, and ProseMirror then builds the whole document's DOM again: on a long
 * Doc a second of work right after it opened. The functions do the same as the ones the view
 * already holds, so the call is skipped while the view has them. After `EditorContent`
 * unmounts (it clears them) the next mount sets them as before.
 */
export function keepNodeViews(editor: Editor): void {
  const create = editor.createNodeViews.bind(editor);
  editor.createNodeViews = () => {
    if (editor.isDestroyed) return;
    const current = editor.view.props.nodeViews;
    if (current && Object.keys(current).length > 0) return;
    create();
  };
}

export const TextEditorStableNodeViews = Extension.create({
  name: "textEditorStableNodeViews",
  // Before the view exists: `EditorContent` can mount before `onCreate` runs.
  onBeforeCreate() {
    keepNodeViews(this.editor);
  },
});
