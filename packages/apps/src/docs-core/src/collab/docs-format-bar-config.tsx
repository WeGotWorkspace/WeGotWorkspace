import {
  TEXT_EDITOR_FORMAT_BAR_FULL,
  type TextEditorFormatBarConfig,
} from "@/text-editor-core/src";
import { useDocsFormatBarPlacement } from "@/lib/docs-format-bar-placement";
import { useDocsFonts, type DocsFontsState } from "@/lib/use-docs-fonts";
import { DocsFontsDialog } from "@/docs-core/src/docs-fonts-dialog";

/** The fonts dialog for the format bar's Text menu, bound to one document's fonts. */
export function docsFontsDialog(state: DocsFontsState): TextEditorFormatBarConfig["fontsDialog"] {
  return ({ open, onOpenChange }) => (
    <DocsFontsDialog state={state} open={open} onOpenChange={onOpenChange} />
  );
}

/**
 * The Docs editor's format bar: full, undo/redo and comment only for plain text, or none
 * (a viewer who cannot format). Where it sits follows the device's Docs setting.
 */
export function useDocsFormatBarConfig(
  hidden: boolean,
  minimal = false,
  docPath?: string | null,
): TextEditorFormatBarConfig | false {
  const placement = useDocsFormatBarPlacement();
  const fonts = useDocsFonts(docPath);
  if (hidden) return false;
  // Plain text has nothing to format, but still needs undo, redo and the comment button.
  // From md the bar floats as a pill over the page; below it is a band on top.
  if (minimal) {
    return { groups: ["history"], showPrint: false, size: "lg", placement, floating: "wide" };
  }
  return {
    groups: [...TEXT_EDITOR_FORMAT_BAR_FULL, "align"],
    showPrint: false,
    size: "lg",
    placement,
    floating: "wide",
    fontsDialog: docsFontsDialog(fonts),
  };
}
