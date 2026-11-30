import { useCallback, useEffect, useState } from "react";
import type { Editor } from "@tiptap/react";
import { Pencil, Sparkles } from "lucide-react";
import "@/text-editor-core/src/text-editor-track-changes-augmentation";
import { Button } from "@/button/src/button";
import { ICON_BUTTON_ACTIVE_CLASSNAME } from "@/button/src/button.shared";
import { cn } from "@/lib/utils";
import type { DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { docsLabels } from "@/docs-core/src/docs-labels";
import { useAppToast } from "@/hooks/use-app-toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import {
  editorHasTrackChanges,
  getTrackChangesMode,
} from "@/text-editor-core/src/text-editor-track-changes";

/**
 * The editor's Edit/Suggest mode, re-rendering only when the mode changes (not on every
 * keystroke). `null` while the editor has no track changes.
 */
export function useDocsSuggestMode(editor: Editor | null) {
  const { show } = useAppToast();
  const read = useCallback(
    () => (editorHasTrackChanges(editor) ? getTrackChangesMode(editor) : null),
    [editor],
  );
  const [mode, setMode] = useState(read);

  useEffect(() => {
    setMode(read());
    if (!editor) return;
    // Same value → React skips the render, so typing does not re-render the header.
    const refresh = () => setMode(read());
    editor.on("transaction", refresh);
    return () => {
      editor.off("transaction", refresh);
    };
  }, [editor, read]);

  const setEdit = useCallback(() => {
    if (!editorHasTrackChanges(editor) || getTrackChangesMode(editor) === "edit") return;
    editor.commands.setEditMode();
    show(docsLabels.toastSwitchedToEditMode);
  }, [editor, show]);

  const setSuggest = useCallback(() => {
    if (!editorHasTrackChanges(editor) || getTrackChangesMode(editor) === "suggest") return;
    editor.commands.setSuggestMode();
    show(docsLabels.toastSwitchedToSuggestMode);
  }, [editor, show]);

  return { mode, setEdit, setSuggest };
}

/**
 * Edit and Suggest as menu rows, for the phone header's ⋯ menu where the toggle
 * button does not fit. Empty while the editor has no track changes.
 */
export function useDocsSuggestModeMenuItems(
  editor: Editor | null,
  disabled = false,
): DropdownMenuEntry[] {
  const { mode, setEdit, setSuggest } = useDocsSuggestMode(editor);
  if (mode === null) return [];
  return [
    { type: "heading", id: "editing-mode", label: docsLabels.editingModeAria },
    {
      id: "edit-mode",
      label: docsLabels.editMode,
      icon: <Pencil aria-hidden />,
      checked: mode === "edit",
      disabled,
      onClick: setEdit,
    },
    {
      id: "suggest-mode",
      label: docsLabels.suggestMode,
      icon: <Sparkles aria-hidden />,
      checked: mode === "suggest",
      disabled,
      onClick: setSuggest,
    },
  ];
}

export type DocsCollabSuggestControlsProps = {
  editor: Editor | null;
  className?: string;
  disabled?: boolean;
  /** Visible label (Tasks show-completed pattern); defaults to “Suggest”. */
  suggestLabel?: string;
  /** Aria/tooltip when Suggest is on (action to leave Suggest); defaults to “Edit”. */
  editLabel?: string;
};

/**
 * Suggest-mode toggle for the Docs collab ViewHeader — outline state Button matching
 * Tasks “Show completed” (active when Suggest is on). Phones get Edit and Suggest in the
 * ⋯ menu instead ({@link useDocsSuggestModeMenuItems}).
 */
export function DocsCollabSuggestControls({
  editor,
  className,
  disabled = false,
  suggestLabel = docsLabels.suggestMode,
  editLabel = docsLabels.editMode,
}: DocsCollabSuggestControlsProps) {
  const { mode, setEdit, setSuggest } = useDocsSuggestMode(editor);
  if (mode === null) return null;

  const isSuggest = mode === "suggest";
  const actionLabel = isSuggest ? editLabel : suggestLabel;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          className={cn(
            "docs-collab-suggest-controls",
            isSuggest && ICON_BUTTON_ACTIVE_CLASSNAME,
            className,
          )}
          label={isSuggest ? docsLabels.suggestModeActive : suggestLabel}
          aria-label={actionLabel}
          icon={isSuggest ? <Sparkles aria-hidden /> : <Pencil aria-hidden />}
          onClick={isSuggest ? setEdit : setSuggest}
          size="md"
          variant="outline"
          pressedStyle="selection"
          aria-pressed={isSuggest}
          disabled={disabled}
        />
      </TooltipTrigger>
      <TooltipContent>{actionLabel}</TooltipContent>
    </Tooltip>
  );
}
