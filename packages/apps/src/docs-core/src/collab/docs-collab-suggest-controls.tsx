import { useCallback, useEffect, useState } from "react";
import type { Editor } from "@tiptap/react";
import { ChevronDown, Pencil, Sparkles } from "lucide-react";
import type { TrackChangesMode } from "tiptap-track-changes";
import "@/text-editor-core/src/text-editor-track-changes-augmentation";
import { Button } from "@/button/src/button";
import { cn } from "@/lib/utils";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { docsLabels } from "@/docs-core/src/docs-labels";
import { useAppToast } from "@/hooks/use-app-toast";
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

/** Editing and Suggesting as menu rows: the one list behind the header dropdown and the phone ⋯ menu. */
function suggestModeEntries(
  mode: TrackChangesMode,
  setEdit: () => void,
  setSuggest: () => void,
  disabled: boolean,
): DropdownMenuEntry[] {
  return [
    {
      id: "edit-mode",
      label: docsLabels.editingModeChoice,
      description: docsLabels.editingModeChoiceDescription,
      icon: <Pencil aria-hidden />,
      checked: mode === "edit",
      disabled,
      onClick: setEdit,
    },
    {
      id: "suggest-mode",
      label: docsLabels.suggestingModeChoice,
      description: docsLabels.suggestingModeChoiceDescription,
      icon: <Sparkles aria-hidden />,
      checked: mode === "suggest",
      disabled,
      onClick: setSuggest,
    },
  ];
}

/**
 * Editing and Suggesting as menu rows, for the phone header's ⋯ menu where the dropdown
 * does not fit. Empty while the editor has no track changes.
 */
export function useDocsSuggestModeMenuItems(
  editor: Editor | null,
  disabled = false,
): DropdownMenuEntry[] {
  const { mode, setEdit, setSuggest } = useDocsSuggestMode(editor);
  if (mode === null) return [];
  return [
    { type: "heading", id: "editing-mode", label: docsLabels.editingModeAria },
    ...suggestModeEntries(mode, setEdit, setSuggest, disabled),
  ];
}

export type DocsCollabSuggestControlsProps = {
  editor: Editor | null;
  className?: string;
  disabled?: boolean;
};

/**
 * The editing mode for the Docs collab ViewHeader: a dropdown (like the page setup menu)
 * that shows what you are doing now, Editing or Suggesting, and switches between them.
 * Phones get the same two rows in the ⋯ menu ({@link useDocsSuggestModeMenuItems}).
 */
export function DocsCollabSuggestControls({
  editor,
  className,
  disabled = false,
}: DocsCollabSuggestControlsProps) {
  const { mode, setEdit, setSuggest } = useDocsSuggestMode(editor);
  if (mode === null) return null;

  const isSuggest = mode === "suggest";
  const current = isSuggest ? docsLabels.suggestingModeChoice : docsLabels.editingModeChoice;

  return (
    <DropdownMenu
      align="end"
      sideOffset={10}
      disabled={disabled}
      items={suggestModeEntries(mode, setEdit, setSuggest, false)}
      contentClassName="min-w-[15rem] p-1.5"
      trigger={
        <Button
          className={cn("docs-collab-suggest-controls", className)}
          data-mode={mode}
          label={current}
          aria-label={`${docsLabels.editingModeAria}: ${current}`}
          icon={isSuggest ? <Sparkles aria-hidden /> : <Pencil aria-hidden />}
          trailingIcon={<ChevronDown />}
          size="md"
          variant="outline"
          disabled={disabled}
        />
      }
    />
  );
}
