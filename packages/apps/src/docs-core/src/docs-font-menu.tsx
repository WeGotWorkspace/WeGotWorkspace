import { DropdownMenu } from "@/menu-dropdown/src/dropdown-menu";
import { FormatBarMenuButton } from "@/format-bar/src/format-bar-menu-button";
import {
  DOCS_FONTS,
  docsFontLabel,
  docsFontLabels,
  docsFontsButtonLabel,
  type DocsFont,
  type DocsFonts,
} from "@/lib/docs-fonts";
import type { DocsFontsState } from "@/lib/use-docs-fonts";

export type DocsFontMenuProps = {
  state: DocsFontsState;
  size?: "md" | "lg";
  disabled?: boolean;
};

function faceItems(part: keyof DocsFonts, current: DocsFont, setFont: DocsFontsState["setFont"]) {
  return DOCS_FONTS.map((font) => ({
    id: `font-${part}-${font}`,
    label: docsFontLabel(font),
    checked: current === font,
    onClick: () => setFont(part, font),
  }));
}

/**
 * The format bar's font control: this document's face, or Multiple fonts when headings and
 * body text differ. One menu, two sections: headings and body each take a face (kept for this document);
 * Settings default hands both back to Docs settings.
 */
export function DocsFontMenu({ state, size = "md", disabled = false }: DocsFontMenuProps) {
  const { fonts, overridden, setFont, useDefault } = state;
  const text = docsFontsButtonLabel(fonts);
  return (
    <DropdownMenu
      align="start"
      disabled={disabled}
      items={[
        { type: "heading", label: docsFontLabels.headings },
        ...faceItems("headings", fonts.headings, setFont),
        { type: "separator" },
        { type: "heading", label: docsFontLabels.body },
        ...faceItems("body", fonts.body, setFont),
        { type: "separator" },
        {
          id: "font-default",
          label: docsFontLabels.fontDefault,
          checked: !overridden,
          onClick: useDefault,
        },
      ]}
      trigger={
        <FormatBarMenuButton
          size={size}
          label={`${text}, ${docsFontLabels.fontMenu.toLowerCase()}`}
          text={text}
          disabled={disabled}
        />
      }
    />
  );
}
