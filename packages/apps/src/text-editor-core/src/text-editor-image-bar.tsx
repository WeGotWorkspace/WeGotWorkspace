import type { Editor } from "@tiptap/react";
import { AlignCenter, AlignLeft, AlignRight, MoreVertical } from "lucide-react";
import { IconButton } from "@/button/src/button";
import { DropdownMenu } from "@/menu-dropdown/src/dropdown-menu";
import { FormatBarMenuButton } from "@/format-bar/src/format-bar-menu-button";
import {
  DOCS_IMAGE_WIDTH_PRESETS,
  DOCS_IMAGE_ALIGNS,
  isDocsImageWidthPreset,
  normalizeDocsImageAlign,
  normalizeDocsImageWidth,
  type DocsImageAlign,
} from "@/text-editor-core/src/text-editor-image-attrs";
import {
  deleteDocsImageAt,
  setDocsImageLayoutAt,
} from "@/text-editor-core/src/text-editor-image-commands";
import { FormatBarSeparator } from "@/text-editor-core/src/text-editor-format-bar";
import { useActiveDocsImage } from "@/text-editor-core/src/use-active-docs-image";

const ALIGN_ICONS: Record<DocsImageAlign, typeof AlignLeft> = {
  start: AlignLeft,
  center: AlignCenter,
  end: AlignRight,
};
/** Full width first, then the presets down to a quarter (the shared preset list, reversed). */
const WIDTH_OPTIONS = [...DOCS_IMAGE_WIDTH_PRESETS].reverse().map((width) => ({
  width,
  label: width === 100 ? "Full width" : `${width}%`,
}));
/** About the bar's width in px: its end edge never sits closer to the sheet's start than this. */
const BAR_MIN_END = 260;
const ALIGN_LABELS: Record<DocsImageAlign, string> = {
  start: "Align start",
  center: "Align center",
  end: "Align end",
};

const DOCS_IMAGE_BAR_LABELS = {
  bar: "Image",
  align: "Image alignment",
  width: "Image width",
  more: "More image actions",
  replace: "Replace",
  remove: "Remove",
} as const;

export type TextEditorImageBarProps = {
  editor: Editor | null;
  /** Opens the picker to swap the picture at this position. Omitted: no Replace item. */
  onReplaceImage?: (pos: number) => void;
};

/**
 * The format bar, specialised: floats over the focused image with alignment, width presets
 * (a read-only chip shows a width set by dragging) and a ... menu for Replace and Delete.
 */
export function TextEditorImageBar({ editor, onReplaceImage }: TextEditorImageBarProps) {
  const active = useActiveDocsImage(editor);
  if (!editor || !active) return null;

  const { pos, node, rect, viewportTop, liveWidth, rtl } = active;
  const width = liveWidth ?? normalizeDocsImageWidth(node.attrs.width);
  const align = normalizeDocsImageAlign(node.attrs.align) ?? "start";
  const AlignIcon = ALIGN_ICONS[align];
  const custom = width != null && !isDocsImageWidthPreset(width);
  const refocus = () => editor.chain().setNodeSelection(pos).focus().run();
  const setLayout = (attrs: Parameters<typeof setDocsImageLayoutAt>[2]) => {
    setDocsImageLayoutAt(editor, pos, attrs);
    refocus();
  };

  return (
    <div
      role="toolbar"
      aria-label={DOCS_IMAGE_BAR_LABELS.bar}
      // Plain string, not `cn`: tailwind-merge would drop the base class next to the modifier.
      className="text-editor-format-bar text-editor-format-bar--floating floating-toolbar no-print"
      data-size="md"
      data-anchor={rtl ? "start" : "end"}
      data-placement={viewportTop < 110 ? "below" : "above"}
      style={{
        // On the picture's end edge (right in English), not centred over it. A narrow
        // picture near the page edge would push the bar out of the sheet: keep room for it.
        left: rtl ? rect.left : Math.max(rect.left + rect.width, BAR_MIN_END),
        top: viewportTop < 110 ? rect.top + rect.height : rect.top,
      }}
      // Keep the caret / selection where it is: the bar acts on the image, not on focus.
      onMouseDown={(event) => event.preventDefault()}
    >
      <div className="text-editor-format-bar__controls">
        <DropdownMenu
          align="start"
          trigger={
            <FormatBarMenuButton
              size="md"
              label={DOCS_IMAGE_BAR_LABELS.align}
              icon={<AlignIcon className="rtl:-scale-x-100" aria-hidden />}
            />
          }
          items={DOCS_IMAGE_ALIGNS.map((option) => {
            const Icon = ALIGN_ICONS[option];
            return {
              id: option,
              label: ALIGN_LABELS[option],
              icon: <Icon className="rtl:-scale-x-100" aria-hidden />,
              checked: option === align,
              onClick: () => setLayout({ align: option === "start" ? null : option }),
            };
          })}
        />
        <FormatBarSeparator />
        <DropdownMenu
          align="start"
          trigger={
            <FormatBarMenuButton
              size="md"
              label={`${DOCS_IMAGE_BAR_LABELS.width}${width == null ? "" : `, ${width}%`}`}
              text={width == null ? "Size" : `${width}%`}
            />
          }
          items={[
            ...WIDTH_OPTIONS.map((option) => ({
              id: String(option.width),
              label: option.label,
              checked: option.width === width,
              onClick: () => setLayout({ width: option.width }),
            })),
            ...(custom
              ? [{ id: "custom", label: `Custom (${width}%)`, checked: true, disabled: true }]
              : []),
          ]}
        />
        <FormatBarSeparator />
        <DropdownMenu
          align="end"
          trigger={
            <IconButton
              type="button"
              size="md"
              variant="outline"
              label={DOCS_IMAGE_BAR_LABELS.more}
              icon={<MoreVertical />}
            />
          }
          items={[
            ...(onReplaceImage
              ? [
                  {
                    id: "replace",
                    label: DOCS_IMAGE_BAR_LABELS.replace,
                    onClick: () => onReplaceImage(pos),
                  },
                ]
              : []),
            {
              id: "remove",
              label: DOCS_IMAGE_BAR_LABELS.remove,
              severity: "danger" as const,
              onClick: () => deleteDocsImageAt(editor, pos),
            },
          ]}
        />
      </div>
    </div>
  );
}
