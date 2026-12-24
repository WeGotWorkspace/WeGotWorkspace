import type { Editor } from "@tiptap/react";
import type { MutableRefObject, Dispatch, SetStateAction } from "react";
import {
  findCommentMarkIdInSelection,
  findCommentMarkRange,
  syncPersistedCommentMarks,
} from "@/text-editor-core/src/text-editor-comment-commands";
import type { DocsCommentThread } from "@/text-editor-core/docs-collab/docs-comments-types";

/**
 * True when a selection reaches beyond the comment's text, such as a double-click on a
 * paragraph that holds one: that selection is the person's, so opening the thread must
 * not pull it into the comment.
 */
export function selectionExceedsComment(editor: Editor, threadId: string): boolean {
  const range = findCommentMarkRange(editor.state.doc, threadId);
  if (!range) return false;
  const { from, to } = editor.state.selection;
  return from < range.from || to > range.to;
}

export function markCommentThreadActive(
  threadId: string,
  activeThreadIdRef: MutableRefObject<string | null>,
  dismissedSelectionRef: MutableRefObject<{ from: number; to: number } | null>,
  setActiveThreadId: Dispatch<SetStateAction<string | null>>,
): void {
  dismissedSelectionRef.current = null;
  activeThreadIdRef.current = threadId;
  setActiveThreadId(threadId);
}

/**
 * `openThreads` is null while the Doc's thread list has not loaded: the marks
 * are then left alone, since an empty list would strip every one of them.
 */
function syncMarksWhenLoaded(editor: Editor, openThreads: DocsCommentThread[] | null): void {
  if (openThreads) syncPersistedCommentMarks(editor, openThreads);
}

export function activateCommentThreadInEditor(
  editor: Editor,
  threadId: string,
  openThreads: DocsCommentThread[] | null,
  clickPos?: number,
): void {
  syncMarksWhenLoaded(editor, openThreads);

  if (clickPos != null) {
    editor.commands.selectComment(threadId, { caretPos: clickPos });
    return;
  }

  const { empty, $anchor } = editor.state.selection;
  if (!empty) {
    if (selectionExceedsComment(editor, threadId)) {
      editor.commands.selectComment(threadId, { preserveSelection: true });
      return;
    }
    editor.commands.selectComment(threadId, { caretPos: $anchor.pos });
    return;
  }

  editor.commands.selectComment(threadId);
}

export function selectCommentThreadInEditor(
  editor: Editor,
  threadId: string,
  openThreads: DocsCommentThread[] | null,
  openThreadIds: Set<string>,
): void {
  syncMarksWhenLoaded(editor, openThreads);

  const { empty, $anchor } = editor.state.selection;
  const selectedMarkId = findCommentMarkIdInSelection(editor, { allowedIds: openThreadIds });

  if (selectedMarkId === threadId) {
    if (empty || selectionExceedsComment(editor, threadId)) {
      editor.commands.selectComment(threadId, { preserveSelection: true });
    } else {
      editor.commands.selectComment(threadId, { caretPos: $anchor.pos });
    }
    return;
  }

  editor.commands.selectComment(threadId, { caretAt: "start" });
}
