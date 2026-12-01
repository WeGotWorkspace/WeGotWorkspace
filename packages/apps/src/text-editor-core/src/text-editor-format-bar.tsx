import { clsx } from "clsx";
import { useId, useState, type ReactNode } from "react";
import { Editor } from "@tiptap/react";
import { useTextEditorFormatBarState } from "@/text-editor-core/src/use-text-editor-format-bar-state";
import {
  Bold,
  ChevronDown,
  Code,
  Highlighter,
  Image as ImageIcon,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Printer,
  Quote,
  Redo2,
  Strikethrough,
  Underline as UnderlineIcon,
  Undo2,
  Unlink,
} from "lucide-react";
import { printTextEditorSheet } from "@/text-editor-core/src/text-editor-print";
import { Button, IconButton } from "@/button/src/button";
import { FormatBarIconButton } from "@/format-bar/src/format-bar";
import { FormatBarAlignMenu } from "@/format-bar/src/format-bar-align-menu";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import { cn } from "@/lib/utils";
import type { TextEditorFloatingBarPosition } from "@/text-editor-core/src/use-selection-bar-position";
import {
  TEXT_EDITOR_FORMAT_BAR_FULL,
  type TextEditorFormatBarConfig,
  type TextEditorFormatBarGroup,
  type TextEditorFormatBarSize,
} from "@/text-editor-core/src/text-editor-format-bar-config";

type EditorChain = ReturnType<Editor["chain"]>;

/** The shared format-bar button (lifted to the `format-bar` primitive). */
export { FormatBarIconButton };

export const FormatBarSeparator = () => <div className="text-editor-format-bar__sep" />;

export type TextEditorFormatBarProps = {
  editor: Editor | null;
  /** Toolbar sections to show. Defaults to all groups. */
  groups?: readonly TextEditorFormatBarGroup[];
  /** Show a print action that calls `window.print()`. */
  showPrint?: boolean;
  /**
   * When true, disable formatting controls (history, marks, blocks, link, print).
   * Comment and trailing slots stay independently controlled by the caller.
   */
  formattingDisabled?: boolean;
  /** Optional control rendered inline after the link group (e.g. add comment). */
  commentControl?: ReactNode;
  /** Optional controls rendered at the trailing edge of the bar. */
  trailing?: ReactNode;
  /** Opens the Docs image picker (hidden when omitted). */
  onInsertImage?: () => void;
  /** Control size for every button in the bar. Defaults to `md`. */
  size?: TextEditorFormatBarSize;
  className?: string;
  /** Float over the selected text instead of sitting on top (see `TextEditorSelectionBar`). */
  floating?: TextEditorFloatingBarPosition;
};

export function TextEditorFormatBar({
  editor,
  groups = TEXT_EDITOR_FORMAT_BAR_FULL,
  showPrint = true,
  formattingDisabled = false,
  commentControl,
  trailing,
  onInsertImage,
  size = "md",
  className,
  floating,
}: TextEditorFormatBarProps) {
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");
  const linkUrlId = useId();
  const enabled = new Set(groups);

  const state = useTextEditorFormatBarState(editor);

  if (!editor || !state) return null;

  const chain = (): EditorChain => editor.chain().focus();

  const openLinkDialog = () => {
    setLinkUrl(state.currentHref || "");
    setLinkOpen(true);
  };

  const applyLink = () => {
    const url = linkUrl.trim();
    if (!url) {
      chain().unsetLink().run();
    } else {
      chain().extendMarkRange("link").setLink({ href: url }).run();
    }
    setLinkOpen(false);
  };

  const removeLink = () => {
    chain().unsetLink().run();
    setLinkOpen(false);
  };

  const showHistory = enabled.has("history");
  const showHeading = enabled.has("heading");
  const showMarksBasic = enabled.has("marksBasic");
  const showMarksExtra = enabled.has("marksExtra");
  const showMarks = showMarksBasic || showMarksExtra;
  const showBlocksBasic = enabled.has("blocksBasic");
  const showBlocksExtra = enabled.has("blocksExtra");
  const showBlocks = showBlocksBasic || showBlocksExtra;
  const showLink = enabled.has("link");
  const showAlign = enabled.has("align");
  const showComment = Boolean(commentControl);
  const hasContentBeforeComment =
    showLink || showAlign || showHistory || showHeading || showMarks || showBlocks;
  const headingActive = state.headingLevel > 0;
  // Shown on the trigger; the accessible name leads with it (WCAG 2.5.3).
  const headingTriggerLabel = headingActive ? `H${state.headingLevel}` : "Text";

  if (
    !showHistory &&
    !showHeading &&
    !showMarks &&
    !showBlocks &&
    !showLink &&
    !showAlign &&
    !showComment &&
    !showPrint &&
    !trailing &&
    !onInsertImage
  ) {
    return null;
  }

  return (
    <div
      // `clsx` for the floating modifier: tailwind-merge would drop the base class next to it.
      className={
        floating
          ? clsx(
              "text-editor-format-bar text-editor-format-bar--floating floating-toolbar no-print",
              className,
            )
          : cn("text-editor-format-bar no-print", className)
      }
      data-size={size}
      data-anchor={floating?.anchor}
      data-placement={floating?.placement}
      style={floating ? { left: floating.left, top: floating.top } : undefined}
      // Keep the selection where it is: the bar acts on the text, not on focus.
      // Portalled menus and the link dialog bubble through React, not the DOM: leave those alone.
      onMouseDown={
        floating
          ? (event) => {
              if (event.currentTarget.contains(event.target as Node)) event.preventDefault();
            }
          : undefined
      }
    >
      <div className="text-editor-format-bar__controls">
        {showHistory ? (
          <>
            <FormatBarIconButton
              size={size}
              label="Undo"
              disabled={formattingDisabled || !state.canUndo}
              onClick={() => chain().undo().run()}
              icon={<Undo2 />}
            />
            <FormatBarIconButton
              size={size}
              label="Redo"
              disabled={formattingDisabled || !state.canRedo}
              onClick={() => chain().redo().run()}
              icon={<Redo2 />}
            />
          </>
        ) : null}
        {showHistory && (showHeading || showMarks || showBlocks || showLink) ? (
          <FormatBarSeparator />
        ) : null}
        {showHeading ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                aria-label={`${headingTriggerLabel}, heading level`}
                disabled={formattingDisabled}
                size={size}
                variant="outline"
                className="text-editor-format-bar__heading-trigger"
              >
                <span className="text-editor-format-bar__heading-trigger-label">
                  {headingTriggerLabel}
                </span>
                <ChevronDown className="text-editor-format-bar__heading-trigger-chevron" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="text-editor-format-bar__heading-menu">
              <DropdownMenuItem
                onClick={() => chain().setParagraph().run()}
                className={cn(
                  "text-editor-format-bar__heading-option",
                  state.headingLevel === 0 && "text-editor-format-bar__heading-option--selected",
                )}
              >
                <span className="text-editor-format-bar__heading-option-label">Text</span>
              </DropdownMenuItem>
              {([1, 2, 3, 4, 5, 6] as const).map((lvl) => (
                <DropdownMenuItem
                  key={lvl}
                  onClick={() => chain().toggleHeading({ level: lvl }).run()}
                  className={cn(
                    "text-editor-format-bar__heading-option",
                    state.headingLevel === lvl &&
                      "text-editor-format-bar__heading-option--selected",
                  )}
                >
                  <span className="text-editor-format-bar__heading-option-label">
                    Heading {lvl}
                  </span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {showHeading && showMarks ? <FormatBarSeparator /> : null}
        {showMarksBasic ? (
          <>
            <FormatBarIconButton
              size={size}
              label="Bold"
              active={state.bold}
              disabled={formattingDisabled}
              onClick={() => chain().toggleBold().run()}
              icon={<Bold />}
            />
            <FormatBarIconButton
              size={size}
              label="Italic"
              active={state.italic}
              disabled={formattingDisabled}
              onClick={() => chain().toggleItalic().run()}
              icon={<Italic />}
            />
            <FormatBarIconButton
              size={size}
              label="Underline"
              active={state.underline}
              disabled={formattingDisabled}
              onClick={() => chain().toggleUnderline().run()}
              icon={<UnderlineIcon />}
            />
          </>
        ) : null}
        {showMarksExtra ? (
          <>
            <FormatBarIconButton
              size={size}
              label="Strike"
              active={state.strike}
              disabled={formattingDisabled}
              onClick={() => chain().toggleStrike().run()}
              icon={<Strikethrough />}
            />
            <FormatBarIconButton
              size={size}
              label="Inline code"
              active={state.code}
              disabled={formattingDisabled}
              onClick={() => chain().toggleCode().run()}
              icon={<Code />}
            />
            <FormatBarIconButton
              size={size}
              label="Highlight"
              active={state.highlight}
              disabled={formattingDisabled}
              onClick={() => chain().toggleHighlight().run()}
              icon={<Highlighter />}
            />
          </>
        ) : null}
        {showMarks && (showBlocks || showAlign) ? <FormatBarSeparator /> : null}
        {showAlign ? (
          <>
            <FormatBarAlignMenu
              size={size}
              value={state.textAlign}
              justify
              disabled={formattingDisabled}
              onChange={(align) =>
                chain()
                  .setTextAlign(align ?? "left")
                  .run()
              }
            />
            {showBlocks ? <FormatBarSeparator /> : null}
          </>
        ) : null}
        {showBlocksBasic ? (
          <>
            <FormatBarIconButton
              size={size}
              label="Bullet list"
              active={state.bulletList}
              disabled={formattingDisabled}
              onClick={() => chain().toggleBulletList().run()}
              icon={<List />}
            />
            <FormatBarIconButton
              size={size}
              label="Ordered list"
              active={state.orderedList}
              disabled={formattingDisabled}
              onClick={() => chain().toggleOrderedList().run()}
              icon={<ListOrdered />}
            />
          </>
        ) : null}
        {showBlocksExtra ? (
          <>
            <FormatBarIconButton
              size={size}
              label="Task list"
              active={state.taskList}
              disabled={formattingDisabled}
              onClick={() => chain().toggleTaskList().run()}
              icon={<ListChecks />}
            />
            <FormatBarIconButton
              size={size}
              label="Blockquote"
              active={state.blockquote}
              disabled={formattingDisabled}
              onClick={() => chain().toggleBlockquote().run()}
              icon={<Quote />}
            />
            <FormatBarIconButton
              size={size}
              label="Divider"
              disabled={formattingDisabled}
              onClick={() => chain().setHorizontalRule().run()}
              icon={<Minus />}
            />
          </>
        ) : null}
        {/* Link sits in the blocksExtra cluster (quote / divider); sep only when blocks are off. */}
        {!showBlocks && (showMarks || showHeading || showHistory) && showLink ? (
          <FormatBarSeparator />
        ) : null}
        {showLink ? (
          <FormatBarIconButton
            size={size}
            label="Link"
            active={state.link}
            disabled={formattingDisabled}
            onClick={openLinkDialog}
            icon={<Link2 />}
          />
        ) : null}
        {onInsertImage ? (
          <FormatBarIconButton
            size={size}
            label="Insert image"
            disabled={formattingDisabled}
            onClick={onInsertImage}
            icon={<ImageIcon />}
          />
        ) : null}
        {showComment && hasContentBeforeComment ? <FormatBarSeparator /> : null}
        {commentControl}
      </div>
      {showPrint || trailing ? (
        <div className="text-editor-format-bar__end">
          {showPrint ? (
            <div className="text-editor-format-bar__print">
              <button
                type="button"
                disabled={formattingDisabled}
                onClick={() => printTextEditorSheet(editor)}
                className="text-editor-format-bar__print-btn"
              >
                <Printer className="h-3.5 w-3.5" /> Print
              </button>
            </div>
          ) : null}
          {trailing}
        </div>
      ) : null}

      <Dialog open={linkOpen} onOpenChange={setLinkOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{state.link ? "Edit link" : "Add link"}</DialogTitle>
          </DialogHeader>
          <FieldLabelRow layout="inline" fill label="URL" htmlFor={linkUrlId}>
            <Input
              id={linkUrlId}
              autoFocus
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  applyLink();
                }
              }}
              placeholder="https://example.com"
            />
          </FieldLabelRow>
          <DialogFooter
            start={
              state.link ? (
                <IconButton
                  variant="outline"
                  severity="danger"
                  size="md"
                  icon={<Unlink className="size-3.5" aria-hidden />}
                  label="Remove"
                  onClick={removeLink}
                />
              ) : null
            }
          >
            <Button type="button" variant="outline" onClick={() => setLinkOpen(false)}>
              Cancel
            </Button>
            <Button type="button" onClick={applyLink}>
              {state.link ? "Update" : "Add"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export type { TextEditorFormatBarConfig, TextEditorFormatBarGroup };
export {
  TEXT_EDITOR_FORMAT_BAR_FULL,
  TEXT_EDITOR_FORMAT_BAR_GROUPS,
  resolveTextEditorFormatBarConfig,
} from "@/text-editor-core/src/text-editor-format-bar-config";
