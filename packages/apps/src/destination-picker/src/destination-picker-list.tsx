import type { AriaAttributes, ReactNode } from "react";
import { useMemo } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { WORKSPACE_LIST_SPACER_ATTR } from "@/workspace-list/src/use-workspace-list-measure";
import { useWorkspaceListRows } from "@/workspace-list/src/use-workspace-list-rows";
import "@/ui/list-table.css";
import "@/destination-picker/src/destination-picker.css";

/** A column after the name: its head (a label or a sort button) and a cell per item. */
export type DestinationPickerColumn<T> = {
  key: string;
  head: ReactNode;
  ariaSort?: AriaAttributes["aria-sort"];
  align?: "start" | "end";
  /** A fixed width (the name takes the rest). */
  width?: string;
  cell: (item: T) => ReactNode;
};

export type DestinationPickerListProps<T> = {
  items: readonly T[];
  getId: (item: T) => string;
  /** The mark before the name: a folder icon, a file avatar. */
  icon: (item: T) => ReactNode;
  /** The name, with anything that goes right after it (share marks, "Current location"). */
  name: (item: T) => ReactNode;
  nameHead: ReactNode;
  nameAriaSort?: AriaAttributes["aria-sort"];
  columns?: readonly DestinationPickerColumn<T>[];
  selectedIds: readonly string[];
  /** The row with the focus ring when nothing is chosen (file-select). */
  activeId?: string | null;
  /** A row that cannot be chosen (a file when picking a folder, Drafts): dimmed, no click. */
  isDisabled?: (item: T) => boolean;
  onSelect: (id: string) => void;
  onOpen: (item: T) => void;
  /** A place you can go into: a chevron at the row's end opens it with one tap. */
  canOpen?: (item: T) => boolean;
  /** The chevron's name ("Open Archive"). */
  openLabel?: (item: T) => string;
  ariaLabel?: string;
  /** Extra classes on each row (an app's own row states). */
  rowClassName?: (item: T) => string | undefined;
};

/** A row's pitch before it is measured: `--list-row-height`, its hairline and the row gap. */
const ROW_ESTIMATE_PX = 48 + 1 + 2;

/**
 * The listing of every folder picker in the suite (Drive and Docs' Move to, Mail's Move,
 * Docs' file select): the list table, one row per place, a Name head and optional columns.
 * Click chooses, double-click (or Enter, through `handlePickerListKeyDown`) opens.
 */
export function DestinationPickerList<T>({
  items,
  getId,
  icon,
  name,
  nameHead,
  nameAriaSort,
  columns = [],
  selectedIds,
  activeId,
  isDisabled,
  onSelect,
  onOpen,
  canOpen,
  openLabel,
  ariaLabel,
  rowClassName,
}: DestinationPickerListProps<T>) {
  // Roving tab stop: the active row, else the first chosen one, else the first row.
  const focusId = useMemo(() => {
    const visible = (id: string | null | undefined): id is string =>
      !!id && items.some((item) => getId(item) === id);
    if (visible(activeId)) return activeId;
    return selectedIds.find(visible) ?? (items[0] ? getId(items[0]) : undefined);
  }, [items, getId, activeId, selectedIds]);
  const columnCount = 1 + columns.length;

  const renderRow = (item: T) => {
    const id = getId(item);
    const disabled = isDisabled?.(item) ?? false;
    const selected = selectedIds.includes(id);
    return (
      <tr
        key={id}
        data-list-item-id={id}
        data-list-item-focus=""
        tabIndex={id === focusId ? 0 : -1}
        aria-selected={selected}
        aria-disabled={disabled || undefined}
        data-state={selected || id === activeId ? "selected" : undefined}
        className={cn("list-table__row destination-picker-list__row", rowClassName?.(item))}
        onClick={disabled ? undefined : () => onSelect(id)}
        onDoubleClick={() => onOpen(item)}
      >
        <td className="destination-picker-list__name-cell">
          <div className="destination-picker-list__name">
            {icon(item)}
            <div className="destination-picker-list__title">{name(item)}</div>
            {canOpen?.(item) ? (
              <button
                type="button"
                tabIndex={-1}
                className="destination-picker-list__open"
                aria-label={openLabel?.(item)}
                onClick={(event) => {
                  event.stopPropagation();
                  onOpen(item);
                }}
              >
                <ChevronRight className="size-4" aria-hidden />
              </button>
            ) : null}
          </div>
        </td>
        {columns.map((column) => (
          <td
            key={column.key}
            className={cn(
              "list-table__muted whitespace-nowrap",
              column.align === "end" && "list-table__cell--end",
            )}
          >
            {column.cell(item)}
          </td>
        ))}
      </tr>
    );
  };

  const pinnedKeys = useMemo(() => (focusId ? [focusId] : undefined), [focusId]);
  const { attachList, rows, dataAttributes } = useWorkspaceListRows({
    items: items as T[],
    getKey: getId,
    renderItem: renderRow,
    estimateSize: () => ROW_ESTIMATE_PX,
    activeId: activeId ?? "",
    pinnedKeys,
    renderSpacer: (size, key) => (
      <tr
        key={key}
        aria-hidden
        className="destination-picker-list__spacer"
        {...{ [WORKSPACE_LIST_SPACER_ATTR]: "" }}
      >
        <td
          colSpan={columnCount}
          style={{ height: `max(0px, calc(${size}px - var(--list-table-row-gap, 0px)))` }}
        />
      </tr>
    ),
    animateReorder: false,
  });

  return (
    <table className="list-table destination-picker-list" role="grid" aria-label={ariaLabel}>
      <thead className="list-head-bar">
        <tr>
          <th
            className="list-table__head-cell destination-picker-list__name-cell"
            aria-sort={nameAriaSort}
          >
            {nameHead}
          </th>
          {columns.map((column) => (
            <th
              key={column.key}
              aria-sort={column.ariaSort}
              style={column.width ? { width: column.width } : undefined}
              className={cn(
                "list-table__head-cell",
                column.align === "end" && "list-table__cell--end",
              )}
            >
              {column.head}
            </th>
          ))}
        </tr>
      </thead>
      <tbody ref={attachList} {...dataAttributes}>
        {rows}
      </tbody>
    </table>
  );
}
