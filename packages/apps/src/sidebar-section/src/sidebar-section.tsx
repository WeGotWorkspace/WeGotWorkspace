import { memo, useId, type ReactNode } from "react";
import { ChevronDown, Eye, EyeOff, Plus } from "lucide-react";
import { IconButton } from "@/button/src/button";
import { MenuItem, type MenuItemProps } from "@/menu-item/src/menu-item";
import type { SidebarSectionToggleAll } from "@/sidebar-section/src/section-toggle-all";
import { useStableMenuItems } from "@/sidebar-section/src/use-stable-menu-items";
import { cn } from "@/lib/utils";
import "@/ui/field-label-row.css";
import "@/sidebar-section/src/sidebar-section.css";

type SidebarSectionProps = {
  title?: string;
  onAdd?: () => void;
  addLabel?: string;
  items?: MenuItemProps[];
  children?: ReactNode;
  className?: string;
  /** Fold state; the list is not rendered while collapsed. Needs {@link onToggleCollapsed}. */
  collapsed?: boolean;
  /** Makes the title a button that folds the section (a chevron after it, like a dropdown). */
  onToggleCollapsed?: () => void;
  /** Under the heading, above the list (e.g. a filter input). Hidden while collapsed. */
  beforeList?: ReactNode;
  /** An eye in the heading that shows or hides every row (needs {@link title}). */
  toggleAll?: SidebarSectionToggleAll;
};

function itemListKey(item: MenuItemProps, index: number): string {
  if (item.to) return item.to;
  if (typeof item.label === "string") return `${index}:${item.label}`;
  return `item-${index}`;
}

/** A row that renders again only when its props change (see `useStableMenuItems`). */
const SidebarMenuItem = memo(MenuItem);

export function SidebarSection({
  title,
  onAdd,
  addLabel = "Add item",
  items,
  children,
  className,
  collapsed = false,
  onToggleCollapsed,
  beforeList,
  toggleAll,
}: SidebarSectionProps) {
  const titleId = useId();
  const listId = useId();
  const folded = Boolean(onToggleCollapsed) && collapsed;
  const rows = useStableMenuItems(items, itemListKey);

  return (
    <section
      className={cn("sidebar-section", className)}
      aria-labelledby={title ? titleId : undefined}
    >
      {title ? (
        <div className="sidebar-section__heading">
          <h4 id={titleId} className={cn("field-label-row__label", "sidebar-section__title")}>
            {onToggleCollapsed ? (
              <button
                type="button"
                className="sidebar-section__fold"
                aria-expanded={!folded}
                aria-controls={listId}
                onClick={onToggleCollapsed}
              >
                <span className="sidebar-section__title-text">{title}</span>
                <ChevronDown className="sidebar-section__chevron" aria-hidden />
              </button>
            ) : (
              title
            )}
          </h4>
          {toggleAll ? (
            <IconButton
              label={toggleAll.label}
              icon={
                toggleAll.checked === false ? (
                  <EyeOff className="size-3.5" aria-hidden />
                ) : (
                  <Eye className="size-3.5" aria-hidden />
                )
              }
              size="xs"
              variant="outline"
              onClick={toggleAll.onToggle}
              className="sidebar-section__toggle-all"
              data-state={
                toggleAll.checked === "mixed" ? "mixed" : toggleAll.checked ? "on" : "off"
              }
            />
          ) : null}
          {onAdd ? (
            <IconButton
              label={addLabel}
              icon={<Plus className="size-3.5" aria-hidden />}
              size="xs"
              variant="outline"
              onClick={onAdd}
              className="sidebar-section__add"
            />
          ) : null}
        </div>
      ) : null}
      {folded ? null : beforeList}
      <ul className="sidebar-section__list" id={listId} hidden={folded}>
        {folded
          ? null
          : rows
            ? rows.map((item, index) => (
                <li key={itemListKey(item, index)}>
                  <SidebarMenuItem {...item} />
                </li>
              ))
            : children}
      </ul>
    </section>
  );
}
