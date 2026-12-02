import {
  TEXT_EDITOR_FORMAT_BAR_FULL,
  type TextEditorFormatBarConfig,
} from "@/text-editor-core/src";
import { useDocsFormatBarPlacement } from "@/lib/docs-format-bar-placement";

/**
 * The Docs editor's format bar: full, undo/redo and comment only for plain text, or none
 * (a viewer who cannot format). Where it sits follows the device's Docs setting.
 */
export function useDocsFormatBarConfig(
  hidden: boolean,
  minimal = false,
): TextEditorFormatBarConfig | false {
  const placement = useDocsFormatBarPlacement();
  if (hidden) return false;
  // Plain text has nothing to format, but still needs undo, redo and the comment button.
  if (minimal) return { groups: ["history"], showPrint: false, size: "lg", placement };
  return {
    groups: [...TEXT_EDITOR_FORMAT_BAR_FULL, "align"],
    showPrint: false,
    size: "lg",
    placement,
  };
}
