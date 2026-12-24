import { ChevronDown } from "lucide-react";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { Tag } from "@/tag/src/tag";
import { FOOTER_TAG_COLORS } from "./detail-footer-tag-colors";
import "./detail-footer-menu-tag.css";

export type DetailFooterMenuTagProps = {
  /** What the chip shows: the choice in force. */
  label: string;
  /** Accessible name of the trigger, led by the label (WCAG 2.5.3). */
  ariaLabel: string;
  /** The choices, canonical rows with a checkmark on the one in force. */
  items: DropdownMenuEntry[];
  testId?: string;
};

/**
 * A footer chip that opens a menu: one count out of several (Docs: words or characters,
 * Sheets: rows or columns). The chip looks like the other footer tags, with a chevron.
 */
export function DetailFooterMenuTag({ label, ariaLabel, items, testId }: DetailFooterMenuTagProps) {
  return (
    <DropdownMenu
      align="end"
      items={items}
      trigger={
        <button
          type="button"
          className="detail-footer-menu-tag"
          data-testid={testId}
          aria-label={ariaLabel}
        >
          <Tag
            label={label}
            colors={FOOTER_TAG_COLORS}
            end={<ChevronDown aria-hidden className="size-3" />}
          />
        </button>
      }
    />
  );
}
