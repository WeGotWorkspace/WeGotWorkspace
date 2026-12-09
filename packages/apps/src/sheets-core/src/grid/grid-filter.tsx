// #2654: a column's filter: the funnel in its header and the menu with the value list. The menu
// is the suite's checkable dropdown (as the Tasks and Drive filters) with a search field on top.
import { ListFilter, ListX } from "lucide-react";
import { forwardRef, useMemo, useState, type ButtonHTMLAttributes } from "react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/ui/tooltip";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import {
  BLANK_VALUE,
  distinctValues,
  filteredColumnIds,
  searchValues,
  withExcluded,
  type SheetFilter,
} from "../filter/filter";
import { FormatBarIconButton } from "@/format-bar/src/format-bar";
import { isFiltering } from "../filter/filter";
import { useSheetFilter } from "../filter/filter-store";
import { sheetsLabels as labels } from "../sheets-labels";
import { keepFromGrid } from "./grid-hidden";

export type ColumnFilterProps = {
  c: number;
  columns: readonly { colId: string; name?: string; ref: string }[];
  rowCount: number;
  filter: SheetFilter;
  setFilter: (next: SheetFilter) => void;
  textAt: (r: number, c: number) => string;
  keep: (r: number) => boolean;
};

/** The suite's filter icon (Tasks, Drive, Docs: `ListFilter`) with the accent dot while filtered. */
export function FilterIcon({ filtered }: { filtered: boolean }) {
  return (
    <span className="sx-filter-icon">
      <ListFilter className="size-4" aria-hidden />
      {filtered ? <span className="sx-filter-dot" aria-hidden /> : null}
    </span>
  );
}

type FilterButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { active: boolean; tip: string };

/** The header button with its tooltip; forwards what a menu trigger hands it. */
const FilterButton = forwardRef<HTMLButtonElement, FilterButtonProps>(function FilterButton(
  { active, tip, children: _children, ...props },
  ref,
) {
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            ref={ref}
            type="button"
            className={`sx-filter-btn${active ? " is-active" : ""}`}
            aria-label={tip}
            {...props}
          >
            <FilterIcon filtered={active} />
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom">{tip}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
});

/** The funnel button of a column header; filled when the column is filtered. */
export function ColumnFilterButton(props: ColumnFilterProps) {
  const { c, columns, filter, setFilter, rowCount, textAt, keep } = props;
  const colId = columns[c]!.colId;
  const name = columns[c]!.name || columns[c]!.ref;
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const active = filteredColumnIds(filter).includes(colId);
  // The list is only made while the menu is open: a header per column would otherwise scan the sheet.
  const all = useMemo(
    () =>
      open
        ? distinctValues(
            rowCount,
            columns.map((col) => col.colId),
            c,
            filter,
            textAt,
            keep,
          )
        : [],
    [open, rowCount, columns, c, filter, textAt, keep],
  );
  const shown = searchValues(all, search);
  const off = new Set(filter?.excluded[colId] ?? []);
  const write = (next: Iterable<string>) => setFilter(withExcluded(filter, colId, [...next]));
  // Select all and Clear act on what the search shows (all of it without a search).
  const setShown = (on: boolean) => {
    const next = new Set(off);
    for (const v of shown) {
      if (on) next.delete(v.value);
      else next.add(v.value);
    }
    write(next);
  };
  // One row for both directions: "Select all" until every shown value is on, then "Select none".
  const allOn = shown.length > 0 && shown.every((v) => !off.has(v.value));
  const items: DropdownMenuEntry[] = [
    {
      id: "toggle-all",
      label: allOn ? labels.filterSelectNone : labels.filterSelectAll,
      keepOpen: true,
      disabled: shown.length === 0,
      onClick: () => setShown(!allOn),
    },
    { type: "separator", id: "values-separator" },
    ...(shown.length === 0
      ? [{ id: "none", label: labels.filterNoMatch, disabled: true }]
      : shown.map((v) => ({
          id: `value:${v.value}`,
          label: v.value === BLANK_VALUE ? labels.filterBlanks : v.value,
          badge: v.count,
          checked: !off.has(v.value),
          keepOpen: true,
          onClick: () => {
            const next = new Set(off);
            if (next.has(v.value)) next.delete(v.value);
            else next.add(v.value);
            write(next);
          },
        }))),
  ];
  return (
    <span style={{ display: "contents" }} {...keepFromGrid}>
      <DropdownMenu
        align="start"
        sideOffset={4}
        contentClassName="sx-filter-menu"
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setSearch("");
        }}
        search={{
          value: search,
          onChange: setSearch,
          label: labels.filterSearch,
          placeholder: labels.filterSearch,
        }}
        items={items}
        trigger={
          <FilterButton
            active={active}
            tip={labels.filterColumn(name)}
            data-testid={`filter-${c}`}
          />
        }
      />
    </span>
  );
}

/** The format bar's filter toggle, and "Clear all filters" while any column is filtered. */
export function SheetsFilterButtons({
  filterKey,
  sheetId,
}: {
  filterKey?: string;
  sheetId: string;
}) {
  const [filter, setFilter] = useSheetFilter(filterKey, sheetId);
  return (
    <>
      <FormatBarIconButton
        size="lg"
        label={labels.filterOn}
        icon={<FilterIcon filtered={isFiltering(filter)} />}
        active={!!filter}
        toggle
        onClick={() => setFilter(filter ? null : { excluded: {} })}
      />
      {isFiltering(filter) ? (
        <FormatBarIconButton
          size="lg"
          label={labels.filterClearAll}
          icon={<ListX aria-hidden />}
          onClick={() => setFilter({ excluded: {} })}
        />
      ) : null}
    </>
  );
}
