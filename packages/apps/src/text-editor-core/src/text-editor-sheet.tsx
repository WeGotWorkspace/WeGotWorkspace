import { EditorContent, type Editor } from "@tiptap/react";
import { clsx } from "clsx";
import type { MouseEvent, ReactNode } from "react";
import { focusTextEditorFromChromeEvent } from "@/text-editor-core/src/text-editor-chrome-focus";
import { TextEditorImageBar } from "@/text-editor-core/src/text-editor-image-bar";
import { TextEditorSlashMenu } from "@/text-editor-core/src/text-editor-slash-menu";
import { TextEditorTableControls } from "@/text-editor-core/src/text-editor-table-controls";
import { useTextEditorFitScale } from "@/text-editor-core/src/use-text-editor-fit-scale";
import "@/ui/paper-sheet.css";

export type TextEditorSheetVariant = "sheet" | "inline";

export type TextEditorSheetProps = {
  editor: Editor | null;
  /** `sheet` = letter layout; `inline` = flush body without page chrome (e.g. notes). */
  variant?: TextEditorSheetVariant;
  /** Grow the sheet to fill a flex parent (e.g. mail compose). Shadow and radius stay on the surface. */
  fill?: boolean;
  /** Slash command menu (off for plain `.txt` mode). */
  slashMenu?: boolean;
  /** Opens the Docs image picker from the slash menu. */
  onInsertImage?: () => void;
  /** Slash menu Image for pictures kept beside the text (Chat attachments). */
  onAttachImage?: () => void;
  /** Opens the Docs image picker to swap the picture at this position (image bar > Replace). */
  onReplaceImage?: (pos: number) => void;
  /** Docs only: slash menu offers Page break. */
  pageBreak?: boolean;
  /** Docs pages on screen: the surface drops its sheet chrome, each page draws its own. */
  paginated?: boolean;
  /** With pages: pages wider than the sheet shrink to fit it. */
  fitToScreen?: boolean;
  /** A format bar floating over the selection (placement `selection`). */
  selectionBar?: ReactNode;
  /** Absolutely positioned overlays (e.g. margin comment cards). */
  overlay?: ReactNode;
  className?: string;
};

/**
 * Letter-sized sheet with inline ProseMirror editing, slash menu, and table controls.
 */
export function TextEditorSheet({
  editor,
  variant = "sheet",
  fill = false,
  slashMenu = true,
  onInsertImage,
  onAttachImage,
  onReplaceImage,
  pageBreak = false,
  paginated = false,
  fitToScreen = false,
  selectionBar,
  overlay,
  className,
}: TextEditorSheetProps) {
  useTextEditorFitScale(editor, fitToScreen && paginated && variant === "sheet");

  const onChromeMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    focusTextEditorFromChromeEvent(event, editor);
  };

  // BEM block/modifiers must NOT pass through `cn` (tailwind-merge): it treats
  // the shared `text-` prefix as one utility group and keeps only the last
  // `text-editor-sheet*` class, silently dropping the base + co-modifiers (e.g.
  // `--fill` next to `--paginated`). `clsx` preserves every class as authored.
  return (
    <div
      className={clsx(
        "text-editor-sheet",
        variant === "inline" && "text-editor-sheet--inline",
        fill && variant === "sheet" && "text-editor-sheet--fill",
        paginated && variant === "sheet" && "text-editor-sheet--paginated",
        className,
      )}
      onMouseDown={onChromeMouseDown}
    >
      <EditorContent
        editor={editor}
        className={variant === "sheet" ? "text-editor-sheet__surface paper-sheet" : undefined}
      />
      {overlay}
      {selectionBar}
      {variant === "sheet" ? (
        <TextEditorImageBar editor={editor} onReplaceImage={onReplaceImage} />
      ) : null}
      {slashMenu ? (
        <TextEditorSlashMenu
          editor={editor}
          onInsertImage={onInsertImage}
          onAttachImage={onAttachImage}
          pageBreak={pageBreak}
        />
      ) : null}
      {/* Table chrome is letter-sheet only — skip for inline chat/message editors. */}
      {variant === "sheet" ? <TextEditorTableControls editor={editor} /> : null}
    </div>
  );
}
