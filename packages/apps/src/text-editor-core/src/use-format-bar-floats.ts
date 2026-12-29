import { useIsMobile } from "@/hooks/use-mobile";
import type { TextEditorFormatBarConfig } from "@/text-editor-core/src/text-editor-format-bar-config";

/** The class that lays the bar on top over the scrolling sheet (text-editor.css). */
export const EDITOR_FLOATING_BAR_CLASS = "editor-floating-bar";

/**
 * Whether the bar on top floats as a pill over the sheet (`floating` in the format bar config):
 * always, or from md only (`wide`). Never while the bar floats over the selection instead.
 */
export function useFormatBarFloats(
  floating: TextEditorFormatBarConfig["floating"] | undefined,
  floatOnSelection: boolean,
): boolean {
  const narrow = useIsMobile();
  if (floatOnSelection) return false;
  return floating === true || (floating === "wide" && !narrow);
}
