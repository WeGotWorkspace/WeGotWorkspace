import {
  TEXT_EDITOR_FORMAT_BAR_FULL,
  type TextEditorFormatBarConfig,
} from "@/text-editor-core/src";
import { useDocsFormatBarPlacement } from "@/lib/docs-format-bar-placement";
import { useDocsFonts, type DocsFontsState } from "@/lib/use-docs-fonts";
import { DocsFontMenu } from "@/docs-core/src/docs-font-menu";

/** The font menu for the format bar, bound to one document's fonts. */
export function docsFontControl(state: DocsFontsState): TextEditorFormatBarConfig["fontControl"] {
  return (size) => <DocsFontMenu state={state} size={size} />;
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
  if (minimal) return { groups: ["history"], showPrint: false, size: "lg", placement };
  return {
    groups: [...TEXT_EDITOR_FORMAT_BAR_FULL, "align"],
    showPrint: false,
    size: "lg",
    placement,
    fontControl: docsFontControl(fonts),
  };
}
