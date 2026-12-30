import { useEffect, useState } from "react";
import type { Editor } from "@tiptap/react";

export type TextEditorFormatBarState = {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  code: boolean;
  highlight: boolean;
  headingLevel: number;
  bulletList: boolean;
  orderedList: boolean;
  taskList: boolean;
  blockquote: boolean;
  link: boolean;
  canUndo: boolean;
  canRedo: boolean;
  currentHref: string;
  /** The block's alignment when it is not the default (left); undefined otherwise. */
  textAlign: "center" | "right" | "justify" | undefined;
};

function readFormatBarState(editor: Editor): TextEditorFormatBarState {
  return {
    bold: editor.isActive("bold"),
    italic: editor.isActive("italic"),
    underline: editor.isActive("underline"),
    strike: editor.isActive("strike"),
    code: editor.isActive("code"),
    highlight: editor.isActive("highlight"),
    headingLevel:
      ([1, 2, 3, 4, 5, 6] as const).find((level) => editor.isActive("heading", { level })) ?? 0,
    bulletList: editor.isActive("bulletList"),
    orderedList: editor.isActive("orderedList"),
    taskList: editor.isActive("taskList"),
    blockquote: editor.isActive("blockquote"),
    link: editor.isActive("link"),
    canUndo: editor.can().undo(),
    canRedo: editor.can().redo(),
    currentHref: (editor.getAttributes("link") as { href?: string }).href ?? "",
    textAlign: (["center", "right", "justify"] as const).find((align) =>
      editor.isActive({ textAlign: align }),
    ),
  };
}

function sameFormatBarState(a: TextEditorFormatBarState, b: TextEditorFormatBarState): boolean {
  for (const key of Object.keys(a) as (keyof TextEditorFormatBarState)[]) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

/**
 * Toolbar toggle state synced from TipTap selection and marks.
 * Subscribes to transaction + selectionUpdate so active buttons stay in sync; the bar renders
 * again only when a button's state changes, not for every typed character.
 */
export function useTextEditorFormatBarState(
  editor: Editor | null,
): TextEditorFormatBarState | null {
  const [synced, setSynced] = useState<{ editor: Editor; state: TextEditorFormatBarState } | null>(
    null,
  );

  useEffect(() => {
    if (!editor) return;
    let last: TextEditorFormatBarState | null = null;
    const sync = () => {
      const next = readFormatBarState(editor);
      if (last && sameFormatBarState(last, next)) return;
      last = next;
      setSynced({ editor, state: next });
    };
    sync();
    editor.on("transaction", sync);
    editor.on("selectionUpdate", sync);
    return () => {
      editor.off("transaction", sync);
      editor.off("selectionUpdate", sync);
    };
  }, [editor]);

  if (!editor) return null;
  // Before the subscription has run for this editor, read it once directly.
  return synced?.editor === editor ? synced.state : readFormatBarState(editor);
}
