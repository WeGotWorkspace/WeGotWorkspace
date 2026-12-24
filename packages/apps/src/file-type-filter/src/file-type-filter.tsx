import type { ReactNode } from "react";
import { ListFilter } from "lucide-react";
import { IconButton } from "@/button/src/button";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import "@/file-type-filter/src/file-type-filter.css";

export type FileTypeFilterOption = {
  id: string;
  label: string;
  icon?: ReactNode;
  checked: boolean;
  onSelect: () => void;
};

export type FileTypeFilterProps = {
  label: string;
  /** A heading over the rows. */
  heading?: string;
  /** "All files": a segment of its own above the types; choosing it unchecks them. */
  allOption: Omit<FileTypeFilterOption, "id">;
  options: readonly FileTypeFilterOption[];
  /** The list shows less (or other) than the default: a dot on the button. */
  filtered: boolean;
  /** The view has no file types to choose (Docs' All Docs, Recent, …). */
  disabled?: boolean;
};

/**
 * The list header's file type filter, beside the view switch (Drive, Docs,
 * Sheets): an icon button with "All files" as one segment and the types as
 * the next. Rows keep the menu open; a dot shows while the filter differs
 * from the default (the Tasks filter's look).
 */
export function FileTypeFilter({
  label,
  heading,
  allOption,
  options,
  filtered,
  disabled,
}: FileTypeFilterProps) {
  const items: DropdownMenuEntry[] = [
    ...(heading ? [{ type: "heading" as const, id: "file-type-heading", label: heading }] : []),
    {
      id: "file-type-all",
      label: allOption.label,
      icon: allOption.icon,
      checked: allOption.checked,
      keepOpen: true,
      onClick: allOption.onSelect,
    },
    { type: "separator", id: "file-type-separator" },
    ...options.map((option) => ({
      id: option.id,
      label: option.label,
      icon: option.icon,
      checked: option.checked,
      keepOpen: true,
      onClick: option.onSelect,
    })),
  ];
  return (
    <DropdownMenu
      align="end"
      items={items}
      disabled={disabled}
      trigger={
        <IconButton
          label={label}
          data-filtered={filtered && !disabled ? "true" : undefined}
          disabled={disabled}
          icon={
            <span className="file-type-filter__icon">
              <ListFilter className="size-4" aria-hidden />
              {filtered && !disabled ? (
                <span className="file-type-filter__dot" aria-hidden />
              ) : null}
            </span>
          }
          size="md"
          variant="outline"
        />
      }
    />
  );
}
